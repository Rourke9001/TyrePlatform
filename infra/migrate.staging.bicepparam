// Staging's values for infra/migrate.bicep. The image comes from the deploy
// job's environment, so a hand run without it fails. Staging logs migrate's
// output in full: it holds no real data (ADR-0017).
using './migrate.bicep'

param env = 'staging'
param migrateImage = readEnvironmentVariable('MIGRATE_IMAGE')
param migrateLog = 'full'
