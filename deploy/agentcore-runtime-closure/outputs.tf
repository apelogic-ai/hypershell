output "request_header_allowlist" {
  description = "Request header the Runtime owner must allow through to the agent."
  value       = ["X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token"]
}
