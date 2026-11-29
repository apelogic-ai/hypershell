data "aws_partition" "current" {}

data "aws_caller_identity" "current" {}

resource "aws_cloudwatch_log_group" "interceptor" {
  name = var.names.interceptor_log_group
  tags = var.tags
}

resource "aws_cloudwatch_log_group" "governor" {
  name = var.names.governor_log_group
  tags = var.tags
}

resource "aws_cloudwatch_log_group" "governor_bootstrap" {
  name = var.names.governor_bootstrap_log_group
  tags = var.tags
}

resource "aws_cloudwatch_log_group" "governor_renewal" {
  name = var.names.governor_renewal_log_group
  tags = var.tags
}

resource "aws_cloudwatch_log_group" "tool_target" {
  name = var.names.tool_log_group
  tags = var.tags
}

# Each item holds the signed flow_grant, current_step, and an epoch-second
# expires_at value. current_step is intentionally unsigned: only the Governor
# can write it, while the signed grant still bounds every allowed step.
resource "aws_dynamodb_table" "authority" {
  name         = var.names.authority_table
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "run_id"
  tags         = var.tags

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
  role                    = aws_iam_role.execution["interceptor"].arn
  runtime                 = var.interceptor_artifact.runtime
  source_code_hash        = var.interceptor_artifact.source_code_hash
  tags                    = var.tags

  environment {
    variables = {
      HYPERSHELL_BACKEND_ID      = var.handler_contract.backend_id
      HYPERSHELL_AUTHORITY_KEYS  = var.handler_contract.authority_keys
      HYPERSHELL_AUTHORITY_TABLE = aws_dynamodb_table.authority.name
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.interceptor,
    aws_iam_role_policy.execution["interceptor"],
  ]
}

resource "aws_lambda_function" "governor" {
  architectures    = ["arm64"]
  filename         = var.governor_artifact.filename
  function_name    = var.names.governor_function
  handler          = var.governor_artifact.handler
  role             = aws_iam_role.execution["governor"].arn
  runtime          = var.governor_artifact.runtime
  source_code_hash = var.governor_artifact.source_code_hash
  tags             = var.tags

  durable_config {
    execution_timeout = var.durable_execution.execution_timeout
    retention_period  = var.durable_execution.retention_period
  }

  environment {
    variables = {
      HYPERSHELL_RUNTIME_ARN                    = aws_bedrockagentcore_agent_runtime.agent.agent_runtime_arn
      HYPERSHELL_API_URL                        = var.handler_contract.api_url
      HYPERSHELL_AUTHORITY_TABLE                = aws_dynamodb_table.authority.name
      HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN = var.governor_credential_secret.secret_arn
      HYPERSHELL_BACKEND_IDENTITY               = var.handler_contract.backend_identity
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.governor,
    aws_iam_role_policy.execution["governor"],
  ]
}

resource "aws_lambda_function" "governor_bootstrap" {
  architectures    = ["arm64"]
  filename         = var.governor_artifact.filename
  function_name    = var.names.governor_bootstrap_function
  handler          = var.governor_artifact.handler
  role             = aws_iam_role.execution["governor_bootstrap"].arn
  runtime          = var.governor_artifact.runtime
  source_code_hash = var.governor_artifact.source_code_hash
  tags             = var.tags

  environment {
    variables = {
      HYPERSHELL_API_URL                        = var.handler_contract.api_url
      HYPERSHELL_BACKEND_IDENTITY               = var.handler_contract.backend_identity
      HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN = var.governor_credential_secret.secret_arn
      HYPERSHELL_GOVERNOR_MODE                  = "register"
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.governor_bootstrap,
    aws_iam_role_policy.execution["governor_bootstrap"],
  ]
}

resource "aws_lambda_invocation" "governor_bootstrap" {
  function_name   = aws_lambda_function.governor_bootstrap.function_name
  input           = jsonencode({})
  lifecycle_scope = "CREATE_ONLY"
}

resource "aws_lambda_function" "governor_renewal" {
  architectures    = ["arm64"]
  filename         = var.governor_artifact.filename
  function_name    = var.names.governor_renewal_function
  handler          = var.governor_artifact.handler
  role             = aws_iam_role.execution["governor_renewal"].arn
  runtime          = var.governor_artifact.runtime
  source_code_hash = var.governor_artifact.source_code_hash
  tags             = var.tags

  environment {
    variables = {
      HYPERSHELL_API_URL                        = var.handler_contract.api_url
      HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN = var.governor_credential_secret.secret_arn
      HYPERSHELL_GOVERNOR_MODE                  = "renew"
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.governor_renewal,
    aws_iam_role_policy.execution["governor_renewal"],
  ]
}

resource "aws_cloudwatch_event_rule" "governor_renewal" {
  name                = var.names.governor_renewal_schedule
  schedule_expression = "rate(${var.governor_renewal_interval_minutes} ${var.governor_renewal_interval_minutes == 1 ? "minute" : "minutes"})"
  tags                = var.tags
}

resource "aws_lambda_permission" "governor_renewal" {
  statement_id  = "${var.names.governor_renewal_schedule}-invoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.governor_renewal.function_name
  principal     = "events.amazonaws.com"
  source_arn    = aws_cloudwatch_event_rule.governor_renewal.arn
}

resource "aws_cloudwatch_event_target" "governor_renewal" {
  rule  = aws_cloudwatch_event_rule.governor_renewal.name
  arn   = aws_lambda_function.governor_renewal.arn
  input = jsonencode({})

  depends_on = [aws_lambda_permission.governor_renewal]
}

resource "aws_lambda_function" "tool_target" {
  architectures    = [var.tool_artifact.architecture]
  filename         = var.tool_artifact.filename
  function_name    = var.names.tool_function
  handler          = var.tool_artifact.handler
  role             = aws_iam_role.execution["tool_target"].arn
  runtime          = var.tool_artifact.runtime
  source_code_hash = var.tool_artifact.source_code_hash
  tags             = var.tags

  environment {
    variables = var.tool_environment
  }

  depends_on = [
    aws_cloudwatch_log_group.tool_target,
    aws_iam_role_policy.execution["tool_target"],
  ]
}

resource "aws_bedrockagentcore_agent_runtime" "agent" {
  agent_runtime_name    = var.names.runtime
  role_arn              = aws_iam_role.execution["runtime"].arn
  environment_variables = var.runtime_environment
  tags                  = var.tags

  agent_runtime_artifact {
    container_configuration {
      container_uri = var.runtime.container_uri
    }
  }

  network_configuration {
    network_mode = "PUBLIC"
  }

  protocol_configuration {
    server_protocol = var.runtime_server_protocol
  }

  request_header_configuration {
    request_header_allowlist = ["X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token"]
  }
}

resource "aws_bedrockagentcore_resource_policy" "runtime" {
  policy       = local.runtime_invocation_boundary
  resource_arn = aws_bedrockagentcore_agent_runtime.agent.agent_runtime_arn

  lifecycle {
    precondition {
      condition     = local.governor_role_arn == aws_iam_role.execution["governor"].arn
      error_message = "The Runtime invocation boundary may allow only the Governor role."
    }
  }
}

resource "aws_bedrockagentcore_gateway" "tools" {
  authorizer_type = "CUSTOM_JWT"
  name            = var.names.gateway
  protocol_type   = "MCP"
  role_arn        = aws_iam_role.execution["gateway"].arn
  tags            = var.tags

  authorizer_configuration {
    custom_jwt_authorizer {
      discovery_url    = var.run_token_authorizer.discovery_url
      allowed_audience = var.run_token_authorizer.allowed_audiences
    }
  }

  interceptor_configuration {
    interception_points = ["REQUEST"]

    interceptor {
      lambda {
        arn = aws_lambda_function.interceptor.arn
      }
    }

    input_configuration {
      pass_request_headers = true
    }
  }

  dynamic "policy_engine_configuration" {
    for_each = var.policy_engine == null ? [] : [var.policy_engine]

    content {
      arn  = policy_engine_configuration.value.arn
      mode = policy_engine_configuration.value.mode
    }
  }

  depends_on = [aws_iam_role_policy.execution["gateway"]]
}
resource "aws_bedrockagentcore_gateway_target" "tools" {
  gateway_identifier = aws_bedrockagentcore_gateway.tools.gateway_id
  name               = var.names.gateway_target

  credential_provider_configuration {
    gateway_iam_role {}
  }

  target_configuration {
    mcp {
      lambda {
        lambda_arn = aws_lambda_function.tool_target.arn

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

  depends_on = [aws_iam_role_policy.execution["gateway"]]
}
