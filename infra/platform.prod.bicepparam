using './platform.bicep'

param env = 'prod'
param pgAdminPassword = readEnvironmentVariable('PG_ADMIN_PASSWORD')
param deployerObjectId = readEnvironmentVariable('DEPLOYER_OBJECT_ID')
param devMachineIp = readEnvironmentVariable('DEV_MACHINE_IP')
param ownerAlertEmail = readEnvironmentVariable('OWNER_ALERT_EMAIL')

param backupRetentionDays = 30

param geoRedundantBackup = 'Enabled'

param pgMaintenanceWindow = { customWindow: 'Enabled', dayOfWeek: 0, startHour: 0, startMinute: 0 }

param lockData = true
