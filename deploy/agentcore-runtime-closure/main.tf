resource "aws_bedrockagentcore_resource_policy" "runtime" {
  resource_arn = var.runtime_arn
  policy = jsonencode({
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
  })
}
