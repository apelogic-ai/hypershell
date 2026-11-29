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

resource "aws_cloudwatch_log_group" "tool_target" {
  name = var.names.tool_log_group
  tags = var.tags
}

resource "aws_lambda_function" "interceptor" {
  architectures           = ["arm64"]
  code_signing_config_arn = var.interceptor_artifact.code_signing_config_arn
  filename                = var.interceptor_artifact.filename
  function_name           = var.names.interceptor_function
  handler                 = var.interceptor_artifact.handler
  role                    = aws_iam_role.interceptor.arn
  runtime                 = var.interceptor_artifact.runtime
  source_code_hash        = var.interceptor_artifact.source_code_hash
  tags                    = var.tags

  environment {
    variables = var.interceptor_environment
  }

  depends_on = [
    aws_cloudwatch_log_group.interceptor,
    aws_iam_role_policy.interceptor,
  ]
}

resource "aws_lambda_function" "governor" {
  architectures    = ["arm64"]
  filename         = var.governor_artifact.filename
  function_name    = var.names.governor_function
  handler          = var.governor_artifact.handler
  role             = aws_iam_role.governor.arn
  runtime          = var.governor_artifact.runtime
  source_code_hash = var.governor_artifact.source_code_hash
  tags             = var.tags

  durable_config {
    execution_timeout = var.durable_execution.execution_timeout
    retention_period  = var.durable_execution.retention_period
  }

  environment {
    variables = var.governor_environment
  }

  depends_on = [
    aws_cloudwatch_log_group.governor,
    aws_iam_role_policy.governor,
  ]
}

resource "aws_lambda_function" "tool_target" {
  architectures    = [var.tool_artifact.architecture]
  filename         = var.tool_artifact.filename
  function_name    = var.names.tool_function
  handler          = var.tool_artifact.handler
  role             = aws_iam_role.tool_target.arn
  runtime          = var.tool_artifact.runtime
  source_code_hash = var.tool_artifact.source_code_hash
  tags             = var.tags

  environment {
    variables = var.tool_environment
  }

  depends_on = [
    aws_cloudwatch_log_group.tool_target,
    aws_iam_role_policy.tool_target,
  ]
}

resource "aws_bedrockagentcore_agent_runtime" "agent" {
  agent_runtime_name    = var.names.runtime
  role_arn              = aws_iam_role.runtime.arn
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

  depends_on = [aws_iam_role_policy.runtime]
}

resource "aws_bedrockagentcore_resource_policy" "runtime" {
  policy       = local.runtime_invocation_boundary
  resource_arn = aws_bedrockagentcore_agent_runtime.agent.agent_runtime_arn

  lifecycle {
    precondition {
      condition     = local.governor_role_arn == aws_iam_role.governor.arn
      error_message = "The Runtime invocation boundary may allow only the Governor role."
    }
  }
}

resource "aws_bedrockagentcore_gateway" "tools" {
  authorizer_type = var.gateway_authorizer_type
  name            = var.names.gateway
  protocol_type   = "MCP"
  role_arn        = aws_iam_role.gateway.arn
  tags            = var.tags

  interceptor_configuration {
    interception_points = ["REQUEST"]

    interceptor {
      lambda {
        arn = aws_lambda_function.interceptor.arn
      }
    }

    input_configuration {
      pass_request_headers = var.gateway_pass_request_headers
    }
  }

  dynamic "policy_engine_configuration" {
    for_each = var.policy_engine == null ? [] : [var.policy_engine]

    content {
      arn  = policy_engine_configuration.value.arn
      mode = policy_engine_configuration.value.mode
    }
  }

  depends_on = [aws_iam_role_policy.gateway]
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

  depends_on = [aws_iam_role_policy.gateway]
}
