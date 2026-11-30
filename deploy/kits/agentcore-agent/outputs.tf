output "runtime_arn" {
  description = "ARN of the AgentCore Runtime."
  value       = aws_bedrockagentcore_agent_runtime.agent.agent_runtime_arn
}

output "runtime_id" {
  description = "Identifier of the AgentCore Runtime."
  value       = aws_bedrockagentcore_agent_runtime.agent.agent_runtime_id
}

output "endpoint_arn" {
  description = "ARN of the AgentCore Runtime endpoint."
  value       = aws_bedrockagentcore_agent_runtime_endpoint.agent.agent_runtime_endpoint_arn
}

output "endpoint_id" {
  description = "Provider identifier (name) of the AgentCore Runtime endpoint."
  value       = aws_bedrockagentcore_agent_runtime_endpoint.agent.name
}

output "gateway_arn" {
  description = "ARN of the optional AgentCore Gateway."
  value       = one(aws_bedrockagentcore_gateway.agent[*].gateway_arn)
}

output "gateway_id" {
  description = "Identifier of the optional AgentCore Gateway."
  value       = one(aws_bedrockagentcore_gateway.agent[*].gateway_id)
}

output "gateway_url" {
  description = "Invocation URL of the optional AgentCore Gateway."
  value       = one(aws_bedrockagentcore_gateway.agent[*].gateway_url)
}

output "target_ids" {
  description = "Gateway target identifiers keyed by the configured target name."
  value = {
    for name, target in aws_bedrockagentcore_gateway_target.mcp_server :
    name => target.target_id
  }
}

output "execution_role_arn" {
  description = "ARN of the runtime execution role."
  value       = aws_iam_role.runtime.arn
}
