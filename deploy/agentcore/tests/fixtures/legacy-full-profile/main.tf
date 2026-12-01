variable "aws_region" { type = any }
variable "names" { type = any }
variable "interceptor_artifact" { type = any }
variable "governor_artifact" { type = any }
variable "tool_artifact" { type = any }
variable "durable_execution" { type = any }
variable "runtime" { type = any }
variable "governor_invoke_runtime" { type = any }
variable "governor_renewal_interval_minutes" { type = any }
variable "handler_contract" { type = any }
variable "governor_credential_secret" { type = any }
variable "run_token_authorizer" { type = any }
variable "tools" { type = any }
variable "runtime_environment" { type = any }

locals {
  execution_role_arn = "arn:aws:iam::aws:role/example-governor-role"
  interceptor_arn    = "arn:aws:lambda:us-east-2:aws:function:example-interceptor"
  tool_target_arn    = "arn:aws:lambda:us-east-2:aws:function:example-tool-function"
  runtime_arn        = "arn:aws:bedrock-agentcore:us-east-2:aws:runtime/example"
}

resource "aws_cloudwatch_log_group" "interceptor" {
  name = var.names.interceptor_log_group
  tags = {}
}

resource "aws_cloudwatch_log_group" "tool_target" {
  name = var.names.tool_log_group
  tags = {}
}

resource "aws_dynamodb_table" "authority" {
  name         = var.names.authority_table
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "run_id"
  tags         = {}

  attribute {
    name = "run_id"
    type = "S"
  }

  ttl {
    attribute_name = "expires_at"
    enabled        = true
  }
}

resource "aws_lambda_function" "interceptor" {
  architectures           = ["arm64"]
  code_signing_config_arn = var.interceptor_artifact.code_signing_config_arn
  filename                = var.interceptor_artifact.filename
  function_name           = var.names.interceptor_function
  handler                 = var.interceptor_artifact.handler
  memory_size             = 512
  role                    = local.execution_role_arn
  runtime                 = var.interceptor_artifact.runtime
  source_code_hash        = var.interceptor_artifact.source_code_hash
  tags                    = {}
  timeout                 = 10

  environment {
    variables = {
      HYPERSHELL_BACKEND_ID      = var.handler_contract.backend_id
      HYPERSHELL_AUTHORITY_KEYS  = var.handler_contract.authority_keys
      HYPERSHELL_AUTHORITY_TABLE = var.names.authority_table
    }
  }
}

resource "aws_lambda_function" "tool_target" {
  architectures    = [var.tool_artifact.architecture]
  filename         = var.tool_artifact.filename
  function_name    = var.names.tool_function
  handler          = var.tool_artifact.handler
  memory_size      = 256
  role             = local.execution_role_arn
  runtime          = var.tool_artifact.runtime
  source_code_hash = var.tool_artifact.source_code_hash
  tags             = {}
  timeout          = 10

  environment {
    variables = {}
  }
}

resource "aws_bedrockagentcore_agent_runtime" "agent" {
  agent_runtime_name = var.names.runtime
  role_arn           = local.execution_role_arn
  environment_variables = merge(var.runtime_environment, {
    HYPERSHELL_GATEWAY_URL = "https://gateway.example.invalid"
  })
  tags = {}

  agent_runtime_artifact {
    container_configuration {
      container_uri = var.runtime.container_uri
    }
  }

  network_configuration {
    network_mode = "PUBLIC"
  }

  protocol_configuration {
    server_protocol = "HTTP"
  }

  request_header_configuration {
    request_header_allowlist = ["X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token"]
  }
}

resource "aws_bedrockagentcore_resource_policy" "runtime" {
  resource_arn = local.runtime_arn
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Deny"
      Action    = "bedrock-agentcore:InvokeAgentRuntime*"
      Principal = "*"
      Resource  = local.runtime_arn
      Condition = {
        ArnNotEquals = {
          "aws:PrincipalArn" = local.execution_role_arn
        }
      }
    }]
  })
}

resource "aws_bedrockagentcore_gateway" "tools" {
  authorizer_type = "CUSTOM_JWT"
  name            = var.names.gateway
  protocol_type   = "MCP"
  role_arn        = local.execution_role_arn
  tags            = {}

  authorizer_configuration {
    custom_jwt_authorizer {
      discovery_url    = "https://issuer.example.invalid/.well-known/openid-configuration"
      allowed_audience = [var.run_token_authorizer.tool_gateway_audience]
    }
  }

  interceptor_configuration {
    interception_points = ["REQUEST"]

    interceptor {
      lambda {
        arn = local.interceptor_arn
      }
    }

    input_configuration {
      pass_request_headers = true
    }
  }
}

resource "aws_bedrockagentcore_gateway_target" "tools" {
  gateway_identifier = "gateway-example"
  name               = var.names.gateway_target

  credential_provider_configuration {
    gateway_iam_role {}
  }

  target_configuration {
    mcp {
      lambda {
        lambda_arn = local.tool_target_arn

        tool_schema {
          dynamic "inline_payload" {
            for_each = { for tool in var.tools : tool.name => tool }

            content {
              name        = inline_payload.value.name
              description = inline_payload.value.description

              input_schema {
                type = "object"

                dynamic "property" {
                  for_each = inline_payload.value.input_properties

                  content {
                    name        = property.value.name
                    type        = property.value.type
                    description = property.value.description
                    required    = property.value.required
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}

output "moved_resource_ids" {
  value = {
    interceptor_log_group = aws_cloudwatch_log_group.interceptor.id
    tool_log_group        = aws_cloudwatch_log_group.tool_target.id
    authority_table       = aws_dynamodb_table.authority.id
    interceptor_function  = aws_lambda_function.interceptor.id
    tool_function         = aws_lambda_function.tool_target.id
    runtime               = aws_bedrockagentcore_agent_runtime.agent.agent_runtime_id
    runtime_policy        = aws_bedrockagentcore_resource_policy.runtime.resource_arn
    gateway               = aws_bedrockagentcore_gateway.tools.gateway_id
    gateway_target        = aws_bedrockagentcore_gateway_target.tools.target_id
  }
}
