mock_provider "aws" {
  override_during = plan
}

variables {
  runtime_arn            = "arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/example"
  entry_gateway_role_arn = "arn:aws:iam::123456789012:role/example-entry"
}

run "produces_the_exact_runtime_closure" {
  command = plan

  assert {
    condition = jsondecode(aws_bedrockagentcore_resource_policy.runtime.policy) == {
      Version = "2012-10-17"
      Statement = [{
        Effect    = "Deny"
        Action    = "bedrock-agentcore:InvokeAgentRuntime*"
        Principal = "*"
        Resource  = var.runtime_arn
        Condition = {
          ArnNotEquals = {
            "aws:PrincipalArn" = var.entry_gateway_role_arn
          }
        }
      }]
    }
    error_message = "The closure policy must deny every Runtime caller except the entry Gateway role."
  }

  assert {
    condition = output.request_header_allowlist == [
      "X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token",
    ]
    error_message = "The closure module must expose only the run-token header required by the IAM-authenticated Runtime."
  }
}
