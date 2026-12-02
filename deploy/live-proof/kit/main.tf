module "agent" {
  source = "../../kits/agentcore-agent"

  name_prefix            = var.name_prefix
  container_image_uri    = var.container_image_uri
  inference_resource_arn = var.inference_resource_arn
  network                = var.network
  gateway                = var.gateway
  tags                   = var.tags
  runtime_environment    = var.runtime_environment
  runtime_authorizer     = var.governance == null ? null : var.governance.jwt_authorizer
}

module "runtime_closure" {
  count  = var.governance == null ? 0 : 1
  source = "../../agentcore-runtime-closure"

  runtime_arn            = module.agent.runtime_arn
  entry_gateway_role_arn = var.governance.entry_gateway_role_arn
  jwt_authorizer         = var.governance.jwt_authorizer
}
