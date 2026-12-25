@description('Region for everything that stores data (ADR-0002).')
param location string = 'southafricanorth'

param env string

@description('Full image reference: on staging the commit tag (crtyrestaging.azurecr.io/tyre-migrate:<sha>), on production the digest the deploy pinned (crtyrestaging.azurecr.io/tyre-migrate@sha256:<digest>, U140).')
param migrateImage string

// Postgres errors can quote row values, and job output goes to Log Analytics, so
// production stays quiet.
@description('What db/migrate-entry.sh logs: full on staging, quiet on production.')
@allowed([ 'full', 'quiet' ])
param migrateLog string

param acrLoginServer string = 'crtyrestaging${environment().suffixes.acrLoginServer}'

var tags = {
  project: 'tyreplatform'
  env: env
}

resource cae 'Microsoft.App/managedEnvironments@2024-03-01' existing = {
  name: 'cae-tyre-${env}'
}

resource migrateIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: 'id-tyre-migrate-${env}'
}

resource kv 'Microsoft.KeyVault/vaults@2023-07-01' existing = {
  name: 'kv-tyre-${env}'
}

resource pg 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' existing = {
  name: 'psql-tyre-${env}'
}

resource migrateJob 'Microsoft.App/jobs@2024-03-01' = {
  name: 'caj-migrate-${env}'
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${migrateIdentity.id}': {} }
  }
  properties: {
    environmentId: cae.id
    configuration: {
      triggerType: 'Manual'
      manualTriggerConfig: {
        parallelism: 1
        replicaCompletionCount: 1
      }
      replicaRetryLimit: 0
      replicaTimeout: 1800
      registries: [
        {
          server: acrLoginServer
          identity: migrateIdentity.id
        }
      ]
      secrets: [
        {
          name: 'pg-admin-password'
          keyVaultUrl: '${kv.properties.vaultUri}secrets/psql-admin-password'
          identity: migrateIdentity.id
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'migrate'
          image: migrateImage
          args: [ migrateLog, 'postgres://tyreadmin@${pg.properties.fullyQualifiedDomainName}:5432/tyre?sslmode=require' ]
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
          env: [ { name: 'PGPASSWORD', secretRef: 'pg-admin-password' } ]
        }
      ]
    }
  }
}
