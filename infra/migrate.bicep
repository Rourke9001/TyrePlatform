// The migration job, caj-migrate-<env> (ADR-0028, TYRE-434, U280). The
// pipeline applies this before infra/app.bicep and runs the job between the
// two, because one ARM deployment cannot run a job and wait for it before it
// updates the API (spec lead's call 2). Everything it references is owned by
// infra/platform.bicep, and it writes no role assignment, so the deploy
// identity's custom role can apply it.

@description('Region for everything that stores data (ADR-0002).')
param location string = 'southafricanorth'

param env string

// Required with no default: a template run without the release's image must
// fail, not migrate from a placeholder.
@description('Full image reference: on staging the commit tag (crtyrestaging.azurecr.io/tyre-migrate:<sha>), on production the digest the deploy pinned (crtyrestaging.azurecr.io/tyre-migrate@sha256:<digest>, U140).')
param migrateImage string

// Quiet on production: a failed statement's error quotes a row, and a job's
// console lines go to Log Analytics (NFR-PRV-007, spec lead's call 15).
@description('What db/migrate-entry.sh logs: full on staging, quiet on production.')
@allowed([ 'full', 'quiet' ])
param migrateLog string

// A string, as in infra/app.bicep: production's deploy identity cannot read
// rg-tyre-staging, where the registry lives (ADR-0017, Registry).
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
      // No retry: a retry over a failed file only meets the dirty flag, so
      // the deploy's re-run is the retry (spec lead's call 5).
      replicaRetryLimit: 0
      replicaTimeout: 1800
      registries: [
        {
          server: acrLoginServer
          identity: migrateIdentity.id
        }
      ]
      secrets: [
        // The admin password reaches the container as PGPASSWORD and no DSN
        // secret exists, so the URL below, the template and any log hold no
        // secret (spec lead's call 3).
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
