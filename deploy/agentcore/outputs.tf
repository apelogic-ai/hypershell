output "gateway_arn" {
  description = "ARN of the MCP tool Gateway."
  value       = one(aws_bedrockagentcore_gateway.tools[*].gateway_arn)
}

output "gateway_id" {
  description = "Identifier of the MCP tool Gateway."
  value       = one(aws_bedrockagentcore_gateway.tools[*].gateway_id)
}

output "gateway_url" {
  description = "Invocation URL of the MCP tool Gateway."
  value       = one(aws_bedrockagentcore_gateway.tools[*].gateway_url)
}

output "runtime_arn" {
  description = "ARN of the AgentCore Runtime."
  value       = one(aws_bedrockagentcore_agent_runtime.agent[*].agent_runtime_arn)
}

output "runtime_id" {
  description = "Identifier of the AgentCore Runtime."
  value       = one(aws_bedrockagentcore_agent_runtime.agent[*].agent_runtime_id)
}

output "interceptor_function_arn" {
  description = "ARN of the Gateway REQUEST interceptor Lambda."
  value       = one(aws_lambda_function.interceptor[*].arn)
}

output "interceptor_alias_arn" {
  description = "Alias-qualified ARN used by the Gateway REQUEST interceptor."
  value       = one(aws_lambda_alias.interceptor[*].arn)
}

output "admission_alias_arn" {
  description = "Alias-qualified ARN used by the entry Gateway REQUEST interceptor."
  value       = one(aws_lambda_alias.admission[*].arn)
}

output "runtime_closure_configuration" {
  description = "Inputs for the separate module that closes an existing Runtime to this entry Gateway."
  value = var.discovery_only ? null : {
    entry_gateway_role_arn   = aws_iam_role.execution["entry_gateway"].arn
    request_header_allowlist = local.runtime_handoff_headers
  }
}

output "governed_runtime_targets" {
  description = "Caller-visible entry target name and invocation path for each governed Runtime ARN."
  value = var.discovery_only ? {} : {
    for target_name, runtime_arn in local.admission_runtime_targets : runtime_arn => {
      target_name     = target_name
      invocation_path = "/${target_name}/invocations"
    }
  }
}

output "governor_function_arn" {
  description = "ARN of the durable Governor Lambda."
  value       = aws_lambda_function.governor.arn
}

output "governor_function_name" {
  description = "Name of the durable Governor Lambda."
  value       = aws_lambda_function.governor.function_name
}

output "governor_renewal_function_name" {
  description = "Name of the Governor renewal Lambda."
  value       = aws_lambda_function.governor_renewal.function_name
}

output "entry_gateway_arn" {
  description = "ARN of the governed entry Gateway."
  value       = one(aws_bedrockagentcore_gateway.entry[*].gateway_arn)
}

output "entry_gateway_url" {
  description = "Invocation URL of the governed entry Gateway."
  value       = one(aws_bedrockagentcore_gateway.entry[*].gateway_url)
}

output "cancel_function_url" {
  description = "IAM-authorized cancellation function URL."
  value       = one(aws_lambda_function_url.cancel[*].function_url)
}

output "authority_table_name" {
  description = "Name of the table holding active governed run authority."
  value       = one(aws_dynamodb_table.authority[*].name)
}

output "tool_function_arn" {
  description = "ARN of the minimal Lambda tool target."
  value       = one(aws_lambda_function.tool_target[*].arn)
}

output "backend_id" {
  description = "Backend identifier returned by registration during a discovery-only apply; null for the full profile."
  value       = try(jsondecode(aws_lambda_invocation.governor_registration[0].result).backendId, null)

  precondition {
    condition     = !var.discovery_only || try(trimspace(jsondecode(aws_lambda_invocation.governor_registration[0].result).backendId) != "", false)
    error_message = "Registration must return a non-empty backendId."
  }
}

output "connection_provisioner" {
  description = "The connection provisioner: its function, role and key, and what the module knows about its network."
  value = var.discovery_only ? null : {
    function_arn = aws_lambda_function.connection_provisioner[0].arn
    role_arn     = aws_iam_role.execution["connection_provisioner"].arn
    key_arn      = aws_kms_key.connection[0].arn
    # What the module itself knows, not what the subnets' routes are: "open" is Lambda's own network;
    # "endpoints-only" means the module's security group is attached, which allows connections to the
    # provisioner's endpoints and nothing else whatever the routes; "operator-managed" means the operator's own
    # security groups are attached and the module restricts nothing.
    network = (
      !local.provisioner_network_enabled ? "open" :
      local.provisioner_own_security_group ? "endpoints-only" : "operator-managed"
    )
    # Whether this module's DNS firewall guards the VPC the provisioner is in.
    dns_firewall = (
      local.provisioner_network_enabled && local.private_network_enabled &&
      length(local.provisioner_vpc_ids) == 1 && contains(local.provisioner_vpc_ids, local.private_network.vpc_id)
    )
    endpoints = { for service, endpoint in aws_vpc_endpoint.connection_provisioner : service => endpoint.id }
  }
}
