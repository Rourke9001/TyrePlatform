@description('Region for everything that stores data (ADR-0002).')
param location string = 'southafricanorth'

param env string

@description('Full image reference: on staging the commit tag (crtyrestaging.azurecr.io/tyre-api:<sha>), on production the digest the deploy pinned (crtyrestaging.azurecr.io/tyre-api@sha256:<digest>, U140).')
param apiImage string

@description('<c|d><run_number>-<run_attempt>-<sha7>: unique per deploy, so a rollback never reuses a revision name.')
@minLength(1)
@maxLength(64)
param revisionSuffix string

// A plain string because ARM needs read access to resolve an existing resource,
// and production's deploy identity has none in the staging group.
param acrLoginServer string = 'crtyrestaging${environment().suffixes.acrLoginServer}'

@description('Production keeps one replica running so the first driver of the day does not wait on a cold start (U139); staging scales to zero (ADR-0001).')
@minValue(0)
@maxValue(2)
param minReplicas int

param authDiscoveryUrl string
param authIssuer string
param authTenantId string
param authAudience string
param authClientId string
param authTenantClaim string

var tags = {
  project: 'tyreplatform'
  env: env
}

resource cae 'Microsoft.App/managedEnvironments@2024-03-01' existing = {
  name: 'cae-tyre-${env}'
}

resource apiIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: 'id-tyre-api-${env}'
}

resource kvApi 'Microsoft.KeyVault/vaults@2023-07-01' existing = {
  name: 'kv-tyre-api-${env}'
}

resource swa 'Microsoft.Web/staticSites@2023-12-01' existing = {
  name: 'stapp-tyre-${env}'
}

resource api 'Microsoft.App/containerApps@2024-03-01' = {
  name: 'ca-api-${env}'
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${apiIdentity.id}': {} }
  }
  properties: {
    managedEnvironmentId: cae.id
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: true
        targetPort: 8080
        allowInsecure: false
      }
      registries: [
        {
          server: acrLoginServer
          identity: apiIdentity.id
        }
      ]
      secrets: [
        {
          name: 'database-url'
          keyVaultUrl: '${kvApi.properties.vaultUri}secrets/database-url'
          identity: apiIdentity.id
        }
      ]
    }
    template: {
      revisionSuffix: revisionSuffix
      containers: [
        {
          name: 'api'
          image: apiImage
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
          env: [
            { name: 'DATABASE_URL', secretRef: 'database-url' }
            // Container Apps ingress appends one X-Forwarded-For entry. Raise
            // this if another proxy goes in front, or every caller shares one
            // rate limit.
            { name: 'TRUSTED_PROXY_HOPS', value: '1' }
            { name: 'AUTH_DISCOVERY_URL', value: authDiscoveryUrl }
            { name: 'AUTH_ISSUER', value: authIssuer }
            { name: 'AUTH_TENANT_ID', value: authTenantId }
            { name: 'AUTH_AUDIENCE', value: authAudience }
            { name: 'AUTH_CLIENT_ID', value: authClientId }
            { name: 'AUTH_TENANT_CLAIM', value: authTenantClaim }
            // Leave ingress corsPolicy unset: the API answers CORS too, and
            // browsers reject two Allow-Origin headers.
            { name: 'CORS_ALLOWED_ORIGINS', value: 'https://${swa.properties.defaultHostname}' }
            { name: 'PHOTO_STORE_URL', value: 'https://sttyre${env}.blob.${environment().suffixes.storage}/photos' }
            { name: 'AZURE_CLIENT_ID', value: apiIdentity.properties.clientId }
          ]
          probes: [
            {
              type: 'Startup'
              httpGet: { path: '/healthz', port: 8080 }
              periodSeconds: 3
              failureThreshold: 10
            }
            {
              type: 'Liveness'
              httpGet: { path: '/healthz', port: 8080 }
              periodSeconds: 30
              failureThreshold: 3
            }
            {
              type: 'Readiness'
              httpGet: { path: '/readyz', port: 8080 }
              periodSeconds: 10
              timeoutSeconds: 3
              failureThreshold: 3
            }
          ]
        }
      ]
      // The API counts its rate limits separately in each replica, so raising
      // maxReplicas loosens them.
      scale: { minReplicas: minReplicas, maxReplicas: 2 }
    }
  }
}

resource dailyJob 'Microsoft.App/jobs@2024-03-01' = {
  name: 'caj-daily-${env}'
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${apiIdentity.id}': {} }
  }
  properties: {
    environmentId: cae.id
    configuration: {
      triggerType: 'Schedule'
      // Azure reads cron in UTC; this is 00:15 in South Africa, which has no
      // daylight saving.
      scheduleTriggerConfig: {
        cronExpression: '15 22 * * *'
        parallelism: 1
        replicaCompletionCount: 1
      }
      replicaRetryLimit: 1
      replicaTimeout: 600
      registries: [
        {
          server: acrLoginServer
          identity: apiIdentity.id
        }
      ]
      secrets: [
        {
          name: 'job-database-url'
          keyVaultUrl: '${kvApi.properties.vaultUri}secrets/job-database-url'
          identity: apiIdentity.id
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'daily'
          image: apiImage
          args: [ 'job', 'daily' ]
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
          env: [ { name: 'DATABASE_URL', secretRef: 'job-database-url' } ]
        }
      ]
    }
  }
}

output apiFqdn string = api.properties.configuration.ingress.fqdn
output latestRevisionName string = api.properties.latestRevisionName
