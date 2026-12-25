@description('Region for everything that stores data (ADR-0002).')
param location string = 'southafricanorth'

// Static Web Apps is not offered in South Africa; only the compiled frontend
// lives here.
param swaLocation string = 'westeurope'

param env string = 'staging'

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

@minValue(7)
@maxValue(35)
param backupRetentionDays int = 7

// Azure fixes this when the server is created. The copy goes to South Africa
// West, so backups stay in the country.
@allowed([ 'Disabled', 'Enabled' ])
param geoRedundantBackup string = 'Disabled'

// Azure reads the start time in UTC and dayOfWeek 0 as Sunday.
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

// Azure patches servers with no custom window at least a week earlier, so
// staging takes each update before production.
param pgMaintenanceWindow maintenanceWindow?

// Deleting a flexible server also deletes its backups, so production locks it
// and the photo store.
param lockData bool = false

var tags = {
  project: 'tyreplatform'
  env: env
}

var roleKeyVaultSecretsOfficer = 'b86a8fe4-44ce-4948-aee5-eccb2c155cd7'
var roleKeyVaultSecretsUser = '4633458b-17de-408a-b874-0445c86b69e6'
var roleStorageBlobDataContributor = 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' existing = {
  name: 'log-tyre-${env}'
}

// With no VNet, this account answers on its public endpoint. Refusing public
// blobs and account keys is what limits that.
resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'sttyre${env}'
  location: location
  tags: tags
  sku: { name: 'Standard_LRS' }
  kind: 'StorageV2'
  properties: {
    minimumTlsVersion: 'TLS1_2'
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    supportsHttpsTrafficOnly: true
    accessTier: 'Hot'
  }
}

resource blobService 'Microsoft.Storage/storageAccounts/blobServices@2023-05-01' = {
  parent: storage
  name: 'default'
  properties: {
    isVersioningEnabled: true
    deleteRetentionPolicy: { enabled: true, days: 30 }
    containerDeleteRetentionPolicy: { enabled: true, days: 30 }
  }
}

resource photosContainer 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-05-01' = {
  parent: blobService
  name: 'photos'
  properties: { publicAccess: 'None' }
}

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

resource kvSecretsOfficerForDeployer 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(kv.id, deployerObjectId, roleKeyVaultSecretsOfficer)
  scope: kv
  properties: {
    principalId: deployerObjectId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleKeyVaultSecretsOfficer)
    principalType: 'User'
  }
}

// The API identity can read every secret in this vault. Never put the database
// admin password here: that login bypasses row-level security.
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

resource kvApiSecretsOfficerForDeployer 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(kvApi.id, deployerObjectId, roleKeyVaultSecretsOfficer)
  scope: kvApi
  properties: {
    principalId: deployerObjectId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleKeyVaultSecretsOfficer)
    principalType: 'User'
  }
}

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

resource kvSecretsForApi 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(kvApi.id, apiIdentity.id, roleKeyVaultSecretsUser)
  scope: kvApi
  properties: {
    principalId: apiIdentity.properties.principalId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleKeyVaultSecretsUser)
    principalType: 'ServicePrincipal'
  }
}

// Azure has no built-in role that writes blobs without also deleting them.
resource photosForApi 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(photosContainer.id, apiIdentity.id, roleStorageBlobDataContributor)
  scope: photosContainer
  properties: {
    principalId: apiIdentity.properties.principalId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleStorageBlobDataContributor)
    principalType: 'ServicePrincipal'
  }
}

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

resource kvSecretsForMigrate 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(kv.id, migrateIdentity.id, roleKeyVaultSecretsUser)
  scope: kv
  properties: {
    principalId: migrateIdentity.properties.principalId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleKeyVaultSecretsUser)
    principalType: 'ServicePrincipal'
  }
}

resource deployIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: 'id-tyre-deploy-${env}'
}

resource deployRole 'Microsoft.Authorization/roleDefinitions@2022-04-01' = {
  name: guid(resourceGroup().id, 'tyre-deploy-role')
  properties: {
    roleName: 'TyrePlatform deploy ${env}'
    description: 'What the pipeline needs to apply infra/migrate.bicep and infra/app.bicep here and start the migration job, and nothing that reaches the storage keys or resets the database admin (TYRE-438, TYRE-434).'
    type: 'CustomRole'
    assignableScopes: [ resourceGroup().id ]
    permissions: [
      {
        actions: [
          '*/read' // does not cover listKeys or listSecrets, which are actions
          'Microsoft.Resources/deployments/*'
          'Microsoft.App/containerApps/write'
          'Microsoft.App/jobs/write'
          'Microsoft.App/jobs/start/action'
          'Microsoft.App/managedEnvironments/join/action'
          'Microsoft.ManagedIdentity/userAssignedIdentities/assign/action'
          'Microsoft.DBforPostgreSQL/flexibleServers/start/action'
          'Microsoft.Web/staticSites/listSecrets/action'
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
    authConfig: {
      activeDirectoryAuth: 'Disabled'
      passwordAuth: 'Enabled'
    }
    storage: { storageSizeGB: 32, autoGrow: 'Enabled' }
    backup: { backupRetentionDays: backupRetentionDays, geoRedundantBackup: geoRedundantBackup }
    highAvailability: { mode: 'Disabled' }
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

// 0.0.0.0 admits all of Azure. Without a VNet, Container Apps has no fixed
// outbound address to allow, so passwords and row-level security are the
// barrier.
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

// Flexible Server refuses CREATE EXTENSION for anything not listed here.
// dependsOn is needed because parallel changes to one server can conflict.
resource pgExtensions 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2024-08-01' = {
  parent: pg
  name: 'azure.extensions'
  properties: {
    value: 'PGCRYPTO,BTREE_GIST'
    source: 'user-override'
  }
  dependsOn: [ pgAllowAzure, pgAllowDev, tyreDb ]
}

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
    // Azure auto-resolves only rules that run often enough, so this runs hourly.
    // Its window sizes skip from one day to two, so the query narrows to 26
    // hours.
    evaluationFrequency: 'PT1H'
    windowSize: 'P2D'
    // The log table does not exist until a container first logs, and Azure
    // otherwise runs the query when creating the rule.
    skipQueryValidation: true
    criteria: {
      allOf: [
        {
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
    // Log lines arrive minutes late, so the window is wider than the interval.
    evaluationFrequency: 'PT5M'
    windowSize: 'PT15M'
    skipQueryValidation: true
    criteria: {
      allOf: [
        {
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

output pgFqdn string = pg.properties.fullyQualifiedDomainName
output swaHostname string = swa.properties.defaultHostname
output kvUri string = kv.properties.vaultUri
output kvApiUri string = kvApi.properties.vaultUri
output blobEndpoint string = storage.properties.primaryEndpoints.blob
output apiIdentityClientId string = apiIdentity.properties.clientId
