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
    entry_gateway_role_arn = aws_iam_role.execution["entry_gateway"].arn
    jwt_authorizer = {
      discovery_url = local.run_token_discovery_url
      audience      = var.run_token_authorizer.runtime_audience
    }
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

output "tool_function_arn" {
  description = "ARN of the minimal Lambda tool target."
  value       = one(aws_lambda_function.tool_target[*].arn)
}
