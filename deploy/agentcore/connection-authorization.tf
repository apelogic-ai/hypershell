resource "aws_bedrockagentcore_workload_identity" "connection_authorization" {
  count = var.discovery_only || var.connection_authorization == null ? 0 : 1

  name                                = local.names.connection_authorization_workload
  allowed_resource_oauth2_return_urls = [var.connection_authorization.return_url]
  tags                                = var.tags
}
