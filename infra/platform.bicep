// The rarely-changing half of an environment (U117, ADR-0017): identities,
// role assignments, data stores and the Container Apps environment. The
// owner applies it by hand (docs/runbooks/environment-release.md, bring-up
// step 4), because the deploy identity's role (the deploy identity section)
// cannot write role assignments (U117). infra/app.bicep is the pipeline's half.
//
// Deployed at resource-group scope into rg-tyre-<env>. Outside Bicep: the
// resource group itself, the budget, Log Analytics, the deploy identity
// id-tyre-deploy-<env> (the credential the pipeline applies infra/app.bicep
// with), and the registry, which is staging's for both environments.
//
// The deploy identity's role is declared in this template, so its reach is
// reviewable here (TYRE-438).
//
// Every apply re-sends pgAdminPassword, devMachineIp and ownerAlertEmail,
// which infra/platform.<env>.bicepparam reads from the apply's environment
// (runbook, bring-up step 4): a different password changes the admin's, a
// stale IP moves the firewall rule, and a different address moves the alert.

@description('Region for everything that stores data (ADR-0002).')
param location string = 'southafricanorth'

// Static Web Apps has no South Africa region (ADR-0002). The SWA serves only
// the compiled frontend from a global CDN. No personal information at rest.
param swaLocation string = 'westeurope'

param env string = 'staging'

// Both environments pull from staging's registry, so these default to it
// whatever env is (ADR-0017, Registry).
param acrName string = 'crtyrestaging'
param acrResourceGroup string = 'rg-tyre-staging'

@secure()
@description('PostgreSQL admin password. Used for migrations and for the provisioning runbook (docs/runbooks/provision-a-user.md). The API connects as app_login, never as this admin: RLS does not bind it (non-negotiable rule 1).')
param pgAdminPassword string

@description('Object id of the deploying user, granted Key Vault Secrets Officer so secrets can be written after deployment.')
param deployerObjectId string

@description('Developer machine IP allowed through the PG firewall for migrations and db-test.')
param devMachineIp string

@description('The owner alert address, read from OWNER_ALERT_EMAIL in the apply environment so it is never committed: the repo is public (ADR-0025).')
param ownerAlertEmail string

// NFR-BAK-003's 30 days, set in production's param file, also cover
// NFR-BAK-002's 7 days of point-in-time restore. Staging keeps 7 (ADR-0017).
@minValue(7)
@maxValue(35)
param backupRetentionDays int = 7

// NFR-BAK-005 and NFR-PRV-008: the copy goes to the paired region, South
// Africa West, so backups stay in South Africa. Azure fixes this when the
// server is created, so production's first apply decides it for the
// server's life.
@allowed([ 'Disabled', 'Enabled' ])
param geoRedundantBackup string = 'Disabled'

// The flexible server's custom window, in UTC.
type maintenanceWindow = {
  customWindow: 'Enabled'
  @minValue(0)
  @maxValue(6)
  dayOfWeek: int
  @minValue(0)
  @maxValue(23)
  startHour: int
  @minValue(0)
  @maxValue(59)
  startMinute: int
}

// NFR-AVL-003: production patches outside 06:00 to 18:00 SAST. Unset keeps
// staging system-managed, so it takes each update at least a week before
// production does.
param pgMaintenanceWindow maintenanceWindow?

// Deleting a flexible server deletes its backups, so production locks it and
// the photo store (NFR-BAK-003, NFR-BAK-007). Only the owner's apply can
// write a lock (U117). CanNotDelete still allows the runbook's firewall PUT
// and start or restart POST.
param lockData bool = false

var tags = {
  project: 'tyreplatform'
  env: env
}

// Azure built-in roles have the same GUIDs in every Entra tenant, so
// hardcoding them is safe and avoids a roleDefinitions lookup at deploy time.
var roleKeyVaultSecretsOfficer = 'b86a8fe4-44ce-4948-aee5-eccb2c155cd7'
var roleKeyVaultSecretsUser = '4633458b-17de-408a-b874-0445c86b69e6'
var roleStorageBlobDataContributor = 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' existing = {
  name: 'log-tyre-${env}'
}

// ---------------------------------------------------------------- storage --

// ACCEPTED TRADE (POC, no VNet exists): no publicNetworkAccess or
// networkAcls is set, so this account answers on its public endpoint.
// allowBlobPublicAccess: false below is the compensating control. Revisit
// before the first commercial contract, per NFR-SEC-014; tracked as
// TYRE-61.
resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'sttyre${env}'
  location: location
  tags: tags
  // Locally redundant in both environments: NFR-BAK-005's one-hour RPO
  // binds the database, and photos rely on NFR-BAK-007's versions (U140).
  sku: { name: 'Standard_LRS' }
  kind: 'StorageV2'
  properties: {
    minimumTlsVersion: 'TLS1_2'
    allowBlobPublicAccess: false
    // Refuses the account key, an account SAS and a service SAS; Entra ID and
    // a user delegation SAS still work (TYRE-437, TYRE-438).
    allowSharedKeyAccess: false
    supportsHttpsTrafficOnly: true
    accessTier: 'Hot'
  }
}

// NFR-BAK-007: an overwritten or deleted photo, or a deleted container, is
// recoverable for 30 days. The same in both environments, since the cost is
// immaterial.
resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storage
  name: 'default'
  properties: {
    isVersioningEnabled: true
    deleteRetentionPolicy: { enabled: true, days: 30 }
    containerDeleteRetentionPolicy: { enabled: true, days: 30 }
  }
}

// Inspection photos (FR-INS-023/024: photos and damage observations per
// position). Private, and reached only by the API's own identity through
// photosForApi: every photograph moves through the API both ways, with no
// signed URL (ADR-0026).
resource photosContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'photos'
  properties: { publicAccess: 'None' }
}

// -------------------------------------------------------------- key vault --

// ACCEPTED TRADE, same as storage above (no VNet, TYRE-61, NFR-SEC-014):
// enableRbacAuthorization is this vault's compensating control. Beside the
// owner, its one reader is id-tyre-migrate-<env>, for caj-migrate-<env>'s
// PGPASSWORD (ADR-0028), and its role reaches every secret here:
// psql-admin-password, pg-app-login-password and pg-app-job-password.
resource kv 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: 'kv-tyre-${env}'
  location: location
  tags: tags
  properties: {
    sku: { family: 'A', name: 'standard' }
    tenantId: tenant().tenantId
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 7
  }
}

// Secrets Officer, not Administrator: the deploying human only writes
// secrets post-deploy, not the vault's own access policies. Does not
// remove the Key Vault Administrator role already granted on the live
// vault; that removal is a manual step (TYRE-63).
resource kvSecretsOfficerForDeployer 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(kv.id, deployerObjectId, roleKeyVaultSecretsOfficer)
  scope: kv
  properties: {
    principalId: deployerObjectId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleKeyVaultSecretsOfficer)
    principalType: 'User'
  }
}

// The API identity reads this vault and no other, because kv holds
// psql-admin-password and tyreadmin bypasses RLS (rule 1, NFR-SEC-004,
// NFR-SEC-012, TYRE-435). Only two DSNs go here, since the API identity
// reads all it holds: database-url (app_login) and job-database-url
// (app_job, for the daily job, which runs as the API identity, ADR-0025).
// Same trade as kv above (TYRE-61).
resource kvApi 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: 'kv-tyre-api-${env}'
  location: location
  tags: tags
  properties: {
    sku: { family: 'A', name: 'standard' }
    tenantId: tenant().tenantId
    enableRbacAuthorization: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 7
  }
}

// The owner writes database-url here (runbook, staging's switch-over
// step 2 and Production bring-up step 5), and job-database-url (runbook,
// The daily job).
resource kvApiSecretsOfficerForDeployer 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(kvApi.id, deployerObjectId, roleKeyVaultSecretsOfficer)
  scope: kvApi
  properties: {
    principalId: deployerObjectId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleKeyVaultSecretsOfficer)
    principalType: 'User'
  }
}

// ------------------------------------------------------- managed identity --

resource apiIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-tyre-api-${env}'
  location: location
  tags: tags
}

module acrPullForApi 'acr-pull.bicep' = {
  name: 'acr-pull-${env}'
  scope: resourceGroup(acrResourceGroup)
  params: {
    acrName: acrName
    principalId: apiIdentity.properties.principalId
    identityId: apiIdentity.id
  }
}

// The API identity's only Key Vault role (TYRE-435); it holds none on kv.
resource kvSecretsForApi 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(kvApi.id, apiIdentity.id, roleKeyVaultSecretsUser)
  scope: kvApi
  properties: {
    principalId: apiIdentity.properties.principalId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleKeyVaultSecretsUser)
    principalType: 'ServicePrincipal'
  }
}

// TYRE-152: the API writes and reads photographs as its own identity, on the
// photos container alone. The least privileged built-in role that writes a
// blob; it also allows delete, which no code path calls and which versioning
// and delete retention above cover (spec, Lead's call 9).
resource photosForApi 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(photosContainer.id, apiIdentity.id, roleStorageBlobDataContributor)
  scope: photosContainer
  properties: {
    principalId: apiIdentity.properties.principalId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleStorageBlobDataContributor)
    principalType: 'ServicePrincipal'
  }
}

// The migration job's identity (ADR-0028, TYRE-434): it pulls tyre-migrate
// and reads psql-admin-password from kv for caj-migrate-<env>
// (infra/migrate.bicep). It is neither the API's identity nor the deploy's,
// so the API never reaches the admin password (rule 1).
resource migrateIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-tyre-migrate-${env}'
  location: location
  tags: tags
}

module acrPullForMigrate 'acr-pull.bicep' = {
  name: 'acr-pull-migrate-${env}'
  scope: resourceGroup(acrResourceGroup)
  params: {
    acrName: acrName
    principalId: migrateIdentity.properties.principalId
    identityId: migrateIdentity.id
  }
}

// At vault scope, not on the one secret: Microsoft advises against roles on
// individual secrets (spec lead's call 4, TYRE-434).
resource kvSecretsForMigrate 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(kv.id, migrateIdentity.id, roleKeyVaultSecretsUser)
  scope: kv
  properties: {
    principalId: migrateIdentity.properties.principalId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleKeyVaultSecretsUser)
    principalType: 'ServicePrincipal'
  }
}

// -------------------------------------------------------- deploy identity --

// Made by hand, with the federated credential every deploy signs in through,
// before the first platform apply (runbook, staging's bring-up step 3,
// Production bring-up step 2).
resource deployIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: 'id-tyre-deploy-${env}'
}

// */read plus the writes the deploy makes, and no Postgres write, storage key
// or authorization write, so a deploy cannot reset tyreadmin's password or
// read the account keys (rule 1, TYRE-437, TYRE-438, U241; section 4.3 of
// docs/superpowers/specs/2026-11-19-deploy-role-check-and-identity-hardening-design.md).
resource deployRole 'Microsoft.Authorization/roleDefinitions@2022-04-01' = {
  name: guid(resourceGroup().id, 'tyre-deploy-role')
  properties: {
    // Unique in the Entra tenant, so it names the environment.
    roleName: 'TyrePlatform deploy ${env}'
    description: 'What the pipeline needs to apply infra/migrate.bicep and infra/app.bicep here and start the migration job, and nothing that reaches the storage keys or resets the database admin (TYRE-438, TYRE-434).'
    type: 'CustomRole'
    assignableScopes: [ resourceGroup().id ]
    permissions: [
      {
        actions: [
          '*/read' // every show and listing, role assignments included; not listKeys or listSecrets
          'Microsoft.Resources/deployments/*' // deploy.yml, Apply the migrate template and Apply the app template
          'Microsoft.App/containerApps/write' // infra/app.bicep, api
          'Microsoft.App/jobs/write' // infra/app.bicep, dailyJob; infra/migrate.bicep, migrateJob
          'Microsoft.App/jobs/start/action' // deploy.yml, Migrate (scripts/deploy-migrate.sh)
          'Microsoft.App/managedEnvironments/join/action' // api, dailyJob and migrateJob in cae-tyre-<env>
          'Microsoft.ManagedIdentity/userAssignedIdentities/assign/action' // id-tyre-api-<env> and id-tyre-migrate-<env>
          'Microsoft.DBforPostgreSQL/flexibleServers/start/action' // deploy.yml, Database running
          'Microsoft.Web/staticSites/listSecrets/action' // deploy.yml, Get deployment token
        ]
        notActions: []
        dataActions: []
        notDataActions: []
      }
    ]
  }
}

resource deployRoleForDeployer 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(resourceGroup().id, deployIdentity.id, deployRole.name)
  properties: {
    principalId: deployIdentity.properties.principalId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', deployRole.name)
    principalType: 'ServicePrincipal'
  }
}

// ----------------------------------------------------------------- postgres --

resource pg 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: 'psql-tyre-${env}'
  location: location
  tags: tags
  sku: {
    name: 'Standard_B1ms'
    tier: 'Burstable'
  }
  properties: {
    version: '16'
    administratorLogin: 'tyreadmin'
    administratorLoginPassword: pgAdminPassword
    // Password auth stays enabled: the whole RLS model runs on database
    // roles (app_login + SET LOCAL app.tenant_id). Entra-only auth would
    // break it (non-negotiable rule 1).
    authConfig: {
      activeDirectoryAuth: 'Disabled'
      passwordAuth: 'Enabled'
    }
    storage: { storageSizeGB: 32, autoGrow: 'Enabled' }
    backup: { backupRetentionDays: backupRetentionDays, geoRedundantBackup: geoRedundantBackup }
    highAvailability: { mode: 'Disabled' }
    // Spread, so a system-managed server's request carries no
    // maintenanceWindow key at all, not an empty one.
    ...(pgMaintenanceWindow == null ? {} : { maintenanceWindow: pgMaintenanceWindow! })
  }
}

resource pgLock 'Microsoft.Authorization/locks@2020-05-01' = if (lockData) {
  name: 'lock-psql-tyre-${env}'
  scope: pg
  properties: {
    level: 'CanNotDelete'
    notes: 'Deleting the server deletes its backups (NFR-BAK-003).'
  }
}

resource storageLock 'Microsoft.Authorization/locks@2020-05-01' = if (lockData) {
  name: 'lock-sttyre${env}'
  scope: storage
  properties: {
    level: 'CanNotDelete'
    notes: 'Deleting the account deletes every photo and its versions (NFR-BAK-007).'
  }
}

// ACCEPTED TRADE, same as storage/KV above (no VNet, TYRE-61): Consumption
// Container Apps have no stable egress IP without VNet integration, so RLS
// and password auth are the actual boundary here too.
resource pgAllowAzure 'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules@2024-08-01' = {
  parent: pg
  name: 'AllowAzureServices'
  properties: { startIpAddress: '0.0.0.0', endIpAddress: '0.0.0.0' }
}

resource pgAllowDev 'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules@2024-08-01' = {
  parent: pg
  name: 'AllowDevMachine'
  properties: { startIpAddress: devMachineIp, endIpAddress: devMachineIp }
}

resource tyreDb 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2024-08-01' = {
  parent: pg
  name: 'tyre'
  properties: { charset: 'UTF8', collation: 'en_US.utf8' }
}

// Flexible Server refuses CREATE EXTENSION for anything not allow-listed
// here, and 000026 needs btree_gist (TYRE-368). The parameter is dynamic:
// no restart. Serialised after the server's other children, which can
// conflict when ARM applies them in parallel.
resource pgExtensions 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2024-08-01' = {
  parent: pg
  name: 'azure.extensions'
  properties: {
    value: 'PGCRYPTO,BTREE_GIST'
    source: 'user-override'
  }
  dependsOn: [ pgAllowAzure, pgAllowDev, tyreDb ]
}

// ---------------------------------------------------------- container apps --

resource cae 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: 'cae-tyre-${env}'
  location: location
  tags: tags
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logs.properties.customerId
        sharedKey: logs.listKeys().primarySharedKey
      }
    }
  }
}

// -------------------------------------------------------- static web app --

resource swa 'Microsoft.Web/staticSites@2023-12-01' = {
  name: 'stapp-tyre-${env}'
  location: swaLocation
  tags: tags
  sku: { name: 'Free', tier: 'Free' }
  properties: {
    stagingEnvironmentPolicy: 'Enabled'
    allowConfigFileUpdates: true
  }
}

// ----------------------------------------------------------------- alerts --

// Production's bring-up may have made this group by hand (runbook,
// Production bring-up step 6); the template takes it over by name.
resource ownerAlerts 'Microsoft.Insights/actionGroups@2023-01-01' = {
  name: 'ag-tyre-owner'
  location: 'global'
  tags: tags
  properties: {
    groupShortName: 'tyreowner'
    enabled: true
    emailReceivers: [ { name: 'owner', emailAddress: ownerAlertEmail } ]
  }
}

// One rule for a run that failed after its retry, never started or logged
// nothing: it fires on a missing success line (NFR-OBS-003, ADR-0025).
resource dailyJobAlert 'Microsoft.Insights/scheduledQueryRules@2023-12-01' = {
  name: 'alert-tyre-daily-job-${env}'
  location: location
  tags: tags
  kind: 'LogAlert'
  properties: {
    description: 'caj-daily-${env} wrote no daily_job_succeeded line in 26 hours (TYRE-371, ADR-0025)'
    severity: 1
    enabled: true
    scopes: [ logs.id ]
    // Hourly keeps the rule stateful, so it resolves itself. The window is
    // the two days Azure allows; the query narrows it to 26 hours, a day plus
    // the run's timeout and ingestion delay.
    evaluationFrequency: 'PT1H'
    windowSize: 'P2D'
    // The table appears only once a container first logs, and Azure runs the
    // query at creation, so a new environment's first apply would fail on it
    // (learn.microsoft.com/azure/azure-monitor/alerts/alerts-troubleshoot-log).
    skipQueryValidation: true
    criteria: {
      allOf: [
        {
          // Fields are parsed, never matched as a substring, because the API
          // logs a caller's key id into the same table (api/internal/bearer).
          query: '''
ContainerAppConsoleLogs_CL
| where TimeGenerated > ago(26h)
| extend entry = parse_json(Log_s)
| where tostring(entry.job) == "daily" and tostring(entry.event) == "daily_job_succeeded"
'''
          timeAggregation: 'Count'
          operator: 'LessThan'
          threshold: 1
          failingPeriods: { numberOfEvaluationPeriods: 1, minFailingPeriodsToAlert: 1 }
        }
      ]
    }
    autoMitigate: true
    actions: { actionGroups: [ ownerAlerts.id ] }
  }
}

// One rule for any API ERROR line: a 500, a handler's panic, a failed
// startup or a dependency that stayed down (NFR-OBS-003). reqlog.AlertLevel
// is the level it counts, and scripts/check-api-alert-contract.mjs holds the
// two together.
resource apiErrorAlert 'Microsoft.Insights/scheduledQueryRules@2023-12-01' = {
  name: 'alert-tyre-api-errors-${env}'
  location: location
  tags: tags
  kind: 'LogAlert'
  properties: {
    description: 'ca-api-${env} wrote an ERROR line (TYRE-507, NFR-OBS-003)'
    severity: 1
    enabled: true
    scopes: [ logs.id ]
    // Five-minute evaluations over a fifteen-minute window: a line reaches the
    // workspace a few minutes after it is written, so a window of one
    // evaluation could slide past it unseen.
    evaluationFrequency: 'PT5M'
    windowSize: 'PT15M'
    // For the daily rule's reason, above: the table appears only once a
    // container first logs.
    skipQueryValidation: true
    criteria: {
      allOf: [
        {
          // One line, because a triple-quoted string does not interpolate
          // ${env}. ContainerAppName_s keeps the jobs' lines out, and the
          // level is parsed, never matched as a substring, as the daily rule
          // does.
          query: 'ContainerAppConsoleLogs_CL | where ContainerAppName_s == "ca-api-${env}" | extend entry = parse_json(Log_s) | where tostring(entry.level) == "ERROR"'
          timeAggregation: 'Count'
          operator: 'GreaterThanOrEqual'
          threshold: 1
          failingPeriods: { numberOfEvaluationPeriods: 1, minFailingPeriodsToAlert: 1 }
        }
      ]
    }
    autoMitigate: true
    actions: { actionGroups: [ ownerAlerts.id ] }
  }
}

// ----------------------------------------------------------------- outputs --

output pgFqdn string = pg.properties.fullyQualifiedDomainName
output swaHostname string = swa.properties.defaultHostname
output kvUri string = kv.properties.vaultUri
output kvApiUri string = kvApi.properties.vaultUri
output blobEndpoint string = storage.properties.primaryEndpoints.blob
output apiIdentityClientId string = apiIdentity.properties.clientId
