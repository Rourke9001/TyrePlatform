// The pipeline's half of an environment (U117, ADR-0017): the API container
// app and the daily job (ADR-0025), applied on every release by
// .github/workflows/deploy.yml, so their secret bindings and settings cannot
// drift from this file. Everything they reference is owned by
// infra/platform.bicep. It writes no role assignment, so the deploy
// identity's custom role, which holds no authorization write, can apply it
// (infra/platform.bicep, TYRE-438). infra/migrate.bicep applies before it
// and its job migrates the database first (ADR-0028). This file names only
// the API's identity: the migration job's reads the admin password (rule 1).

@description('Region for everything that stores data (ADR-0002).')
param location string = 'southafricanorth'

param env string

// Required with no default: a template run without the release's image
// must fail, not revert the app to a placeholder (TYRE-79).
@description('Full image reference: on staging the commit tag (crtyrestaging.azurecr.io/tyre-api:<sha>), on production the digest the deploy pinned (crtyrestaging.azurecr.io/tyre-api@sha256:<digest>, U140).')
param apiImage string

@description('<c|d><run_number>-<run_attempt>-<sha7>: unique per deploy, so a rollback never reuses a revision name.')
@minLength(1)
@maxLength(64)
param revisionSuffix string

// Production pulls from staging's registry (ADR-0017, Registry). A string,
// not an existing registry: production's deploy identity reads its own group
// only and cannot read rg-tyre-staging. The pull itself
// runs as the API's identity, under platform.bicep's AcrPull grant.
param acrLoginServer string = 'crtyrestaging${environment().suffixes.acrLoginServer}'

@description('Production keeps one replica running so the first driver of the day does not wait on a cold start (U139); staging scales to zero (ADR-0001).')
@minValue(0)
@maxValue(2)
param minReplicas int

// ADR-0016's six settings. All are public identifiers, not secrets.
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

// The web origin CORS allows is read off the resource, so it cannot drift
// from it (ADR-0019).
resource swa 'Microsoft.Web/staticSites@2023-12-01' existing = {
  name: 'stapp-tyre-${env}'
}

// platform.bicep's kvSecretsForApi, on kv-tyre-api-<env>, must be live before
// this applies, or the database-url reference fails revision activation with
// a permission error, not a missing secret (runbook, bring-up step 4).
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
      // Single: a failed revision never takes traffic from the one serving.
      activeRevisionsMode: 'Single'
      ingress: {
        external: true
        // The Go API listens on 8080 (PORT default in api/cmd/api/main.go).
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
        // Resolved from Key Vault by the API's managed identity: app_login's
        // credential never exists in this repo, CI or the app config.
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
            // NFR-SEC-007's rate limit reads the caller's address this many
            // entries from the right of X-Forwarded-For. '1' matches the
            // ingress above being the only hop; adding any L7 hop in front
            // and leaving this stale collapses the limit into one bucket.
            { name: 'TRUSTED_PROXY_HOPS', value: '1' }
            { name: 'AUTH_DISCOVERY_URL', value: authDiscoveryUrl }
            { name: 'AUTH_ISSUER', value: authIssuer }
            { name: 'AUTH_TENANT_ID', value: authTenantId }
            { name: 'AUTH_AUDIENCE', value: authAudience }
            { name: 'AUTH_CLIENT_ID', value: authClientId }
            { name: 'AUTH_TENANT_CLAIM', value: authTenantClaim }
            // Go answers CORS for this one origin; ingress corsPolicy stays
            // unset, or a browser sees two Allow-Origin headers (ADR-0019).
            { name: 'CORS_ALLOWED_ORIGINS', value: 'https://${swa.properties.defaultHostname}' }
            // The photos container and the identity that reaches it; the API
            // refuses to start without them (TYRE-152, spec D3).
            { name: 'PHOTO_STORE_URL', value: 'https://sttyre${env}.blob.${environment().suffixes.storage}/photos' }
            { name: 'AZURE_CLIENT_ID', value: apiIdentity.properties.clientId }
          ]
          // Startup and liveness on /healthz, so a database blip makes a
          // replica unready, never restarted; readiness on /readyz, which
          // pings the database (spec section 1). Its 3s timeout sits above
          // the handler's 2s ping budget.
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
      // maxReplicas 2 is the bound the submit rate limiter's per-process
      // counters assume; see ratelimit.go (TYRE-184 F7).
      scale: { minReplicas: minReplicas, maxReplicas: 2 }
    }
  }
}

// The daily job (ADR-0025) runs the release's own image, so the job and the
// API are always one build. job-database-url must exist before the release
// that first applies this, or the release fails (runbook, The daily job).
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
      // Azure reads cron in UTC; 22:15 UTC is 00:15 in South Africa all year,
      // since it keeps no daylight saving time (U232).
      scheduleTriggerConfig: {
        cronExpression: '15 22 * * *'
        parallelism: 1
        replicaCompletionCount: 1
      }
      // One retry (NFR-AVL-006). The run's own deadline, 9 minutes in
      // api/internal/job, ends it before this timeout does.
      replicaRetryLimit: 1
      replicaTimeout: 600
      registries: [
        {
          server: acrLoginServer
          identity: apiIdentity.id
        }
      ]
      secrets: [
        // app_job's DSN, never app_login's: only app_job may list tenants (ADR-0025).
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
