using './migrate.bicep'

param env = 'staging'
param migrateImage = readEnvironmentVariable('MIGRATE_IMAGE')
param migrateLog = 'full'
