locals {
  proof_network = merge(var.network, {
    registry_path = {
      mode = "existing"
    }
  })
}

module "agent" {
  source = "../../kits/agentcore-agent"

  name_prefix            = var.name_prefix
  container_image_uri    = var.container_image_uri
  inference_resource_arn = var.inference_resource_arn
  network                = local.proof_network
  gateway                = var.gateway
  tags                   = var.tags
  runtime_environment    = var.runtime_environment
  runtime_request_header_allowlist = (
    var.governance == null ? [] : var.governance.request_header_allowlist
  )
}

module "runtime_closure" {
  count  = var.governance == null ? 0 : 1
  source = "../../agentcore-runtime-closure"

  runtime_arn            = module.agent.runtime_arn
  entry_gateway_role_arn = var.governance.entry_gateway_role_arn
}
