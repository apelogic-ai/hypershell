locals {
  runtime_request_header_allowlist = setunion(
    var.runtime_request_header_allowlist,
    var.runtime_authorizer == null ? [] : ["Authorization"],
  )
}

resource "aws_bedrockagentcore_agent_runtime" "agent" {
  agent_runtime_name    = local.runtime_name
  role_arn              = aws_iam_role.runtime.arn
  environment_variables = var.runtime_environment
  tags                  = var.tags

  agent_runtime_artifact {
    container_configuration {
      container_uri = var.container_image_uri
    }
  }

  protocol_configuration {
    server_protocol = "HTTP"
  }

  dynamic "authorizer_configuration" {
    for_each = var.runtime_authorizer == null ? [] : [var.runtime_authorizer]

    content {
      custom_jwt_authorizer {
        discovery_url    = authorizer_configuration.value.discovery_url
        allowed_audience = [authorizer_configuration.value.audience]
      }
    }
  }

  dynamic "request_header_configuration" {
    for_each = length(local.runtime_request_header_allowlist) == 0 ? [] : [local.runtime_request_header_allowlist]

    content {
      request_header_allowlist = request_header_configuration.value
    }
  }

  network_configuration {
    network_mode = var.network.mode

    dynamic "network_mode_config" {
      for_each = var.network.mode == "VPC" ? [var.network] : []

      content {
        subnets         = network_mode_config.value.subnet_ids
        security_groups = network_mode_config.value.security_group_ids
      }
    }
  }

  depends_on = [aws_iam_role_policy.runtime]
}

resource "aws_bedrockagentcore_agent_runtime_endpoint" "agent" {
  agent_runtime_id = aws_bedrockagentcore_agent_runtime.agent.agent_runtime_id
  name             = local.endpoint_name
  tags             = var.tags
}

resource "aws_bedrockagentcore_gateway" "agent" {
  count = var.gateway == null ? 0 : 1

  authorizer_type = var.gateway.authorizer_type
  name            = local.gateway_name
  protocol_type   = "MCP"
  role_arn        = aws_iam_role.gateway[0].arn
  tags            = var.tags

  dynamic "authorizer_configuration" {
    for_each = var.gateway.authorizer_type == "CUSTOM_JWT" ? [var.gateway.custom_jwt_authorizer] : []

    content {
      custom_jwt_authorizer {
        discovery_url    = authorizer_configuration.value.discovery_url
        allowed_audience = authorizer_configuration.value.allowed_audiences
        allowed_clients  = authorizer_configuration.value.allowed_clients
        allowed_scopes   = authorizer_configuration.value.allowed_scopes
      }
    }
  }

  dynamic "interceptor_configuration" {
    for_each = var.gateway.interceptor == null ? [] : [var.gateway.interceptor]

    content {
      interception_points = interceptor_configuration.value.interception_points

      interceptor {
        lambda {
          arn = interceptor_configuration.value.lambda_arn
        }
      }

      input_configuration {
        pass_request_headers = interceptor_configuration.value.pass_request_headers
      }
    }
  }

  dynamic "policy_engine_configuration" {
    for_each = var.gateway.policy_engine == null ? [] : [var.gateway.policy_engine]

    content {
      arn  = policy_engine_configuration.value.arn
      mode = policy_engine_configuration.value.mode
    }
  }

  depends_on = [aws_iam_role_policy.gateway_interceptor]
}

resource "aws_bedrockagentcore_gateway_target" "mcp_server" {
  for_each = var.gateway == null ? {} : var.gateway.targets

  gateway_identifier = aws_bedrockagentcore_gateway.agent[0].gateway_id
  name               = "${var.name_prefix}-${each.key}"

  target_configuration {
    mcp {
      mcp_server {
        endpoint = each.value.endpoint
      }
    }
  }
}
