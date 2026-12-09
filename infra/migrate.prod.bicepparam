// Production's values for infra/migrate.bicep. The image comes from the
// deploy job's environment, so a hand run without it fails. Production is
// quiet: an exit code and a version, never migrate's own text (NFR-PRV-007).
using './migrate.bicep'

param env = 'prod'
param migrateImage = readEnvironmentVariable('MIGRATE_IMAGE')
param migrateLog = 'quiet'
