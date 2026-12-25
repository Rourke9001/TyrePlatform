targetScope = 'resourceGroup'

@description('The registry both environments pull from (ADR-0017).')
param acrName string

@description('Principal id of the managed identity that pulls.')
param principalId string

@description('Resource id of the managed identity that pulls. Part of the assignment name, so the API keeps the grant it already has.')
param identityId string

var roleAcrPull = '7f951dda-4ed3-4680-a7ca-43fe172d538d'

resource acr 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  name: acrName
}

resource acrPull 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(acr.id, identityId, roleAcrPull)
  scope: acr
  properties: {
    principalId: principalId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleAcrPull)
    principalType: 'ServicePrincipal'
  }
}
