using './app.bicep'
import { signIn } from './signIn.bicep'

param env = 'staging'
param apiImage = readEnvironmentVariable('API_IMAGE')
param revisionSuffix = readEnvironmentVariable('REVISION_SUFFIX')
param minReplicas = 0

param authDiscoveryUrl = signIn.discoveryUrl
param authIssuer = signIn.issuer
param authTenantId = signIn.tenantId
param authAudience = signIn.audience
param authClientId = signIn.clientId
param authTenantClaim = signIn.tenantClaim
