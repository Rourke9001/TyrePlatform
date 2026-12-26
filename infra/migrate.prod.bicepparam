using './migrate.bicep'

param env = 'prod'
param migrateImage = readEnvironmentVariable('MIGRATE_IMAGE')
param migrateLog = 'quiet'
