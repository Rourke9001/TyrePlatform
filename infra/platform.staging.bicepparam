using './platform.bicep'

param env = 'staging'
param pgAdminPassword = readEnvironmentVariable('PG_ADMIN_PASSWORD')
param deployerObjectId = readEnvironmentVariable('DEPLOYER_OBJECT_ID')
param devMachineIp = readEnvironmentVariable('DEV_MACHINE_IP')
param ownerAlertEmail = readEnvironmentVariable('OWNER_ALERT_EMAIL')
