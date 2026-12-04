mock_provider "aws" {
  override_during = plan

  override_data {
    target = data.aws_partition.current
    values = {
      partition = "aws"
    }
  }

  override_data {
    target = data.aws_caller_identity.current
    values = {
      account_id = "aws"
    }
  }

  override_data {
    target = data.aws_region.current
    values = {
      region = "us-east-2"
    }
  }

  override_resource {
    target = aws_iam_role.runtime
    values = {
      arn = "arn:aws:iam::aws:role/example-agent-runtime"
    }
  }

  override_resource {
    target = aws_bedrockagentcore_agent_runtime.agent
    values = {
      agent_runtime_arn     = "arn:aws:bedrock-agentcore:us-east-2:aws:runtime/example"
      agent_runtime_id      = "runtime-example"
      agent_runtime_version = "2"
    }
  }

  override_resource {
    target = aws_bedrockagentcore_agent_runtime_endpoint.agent
    values = {
      agent_runtime_endpoint_arn = "arn:aws:bedrock-agentcore:us-east-2:aws:runtime-endpoint/example"
    }
  }

  override_resource {
    target = aws_bedrockagentcore_gateway.agent
    values = {
      gateway_arn = "arn:aws:bedrock-agentcore:us-east-2:aws:gateway/example"
      gateway_id  = "gateway-example"
      gateway_url = "https://gateway.example.invalid"
    }
  }

  override_resource {
    target = aws_bedrockagentcore_gateway_target.mcp_server
    values = {
      target_id = "target-example"
    }
  }
}

variables {
  name_prefix         = "example"
  container_image_uri = "${format("%012d", 0)}.dkr.ecr.us-east-2.amazonaws.com/example-agent:fixture"
  tags = {
    Environment = "test"
  }
}

run "defaults_to_an_authorized_gateway" {
  command = plan

  assert {
    condition     = aws_bedrockagentcore_agent_runtime.agent.agent_runtime_name == "example_runtime"
    error_message = "The name prefix must derive the runtime name."
  }

  assert {
    condition     = aws_bedrockagentcore_agent_runtime.agent.network_configuration[0].network_mode == "PUBLIC"
    error_message = "The runtime must use public networking by default."
  }

  assert {
    condition     = aws_bedrockagentcore_agent_runtime.agent.protocol_configuration[0].server_protocol == "HTTP"
    error_message = "The runtime must declare the HTTP server protocol used by the agent container."
  }

  assert {
    condition     = aws_bedrockagentcore_agent_runtime_endpoint.agent.agent_runtime_id == aws_bedrockagentcore_agent_runtime.agent.agent_runtime_id
    error_message = "The endpoint must expose the created runtime."
  }

  assert {
    condition     = output.endpoint_id == "example_endpoint"
    error_message = "The endpoint identifier must expose its provider name."
  }

  assert {
    condition     = length(aws_bedrockagentcore_gateway.agent) == 1 && aws_bedrockagentcore_gateway.agent[0].authorizer_type == "AWS_IAM"
    error_message = "The default gateway must require AWS IAM authorization."
  }

  assert {
    condition     = length(aws_bedrockagentcore_gateway.agent[0].authorizer_configuration) == 0
    error_message = "The AWS IAM default must not emit a JWT configuration."
  }

  assert {
    condition     = output.execution_role_arn == aws_iam_role.runtime.arn
    error_message = "The module must expose the runtime execution role ARN."
  }

  assert {
    condition = (
      aws_bedrockagentcore_agent_runtime.agent.tags["Environment"] == "test" &&
      aws_bedrockagentcore_agent_runtime_endpoint.agent.tags["Environment"] == "test" &&
      aws_bedrockagentcore_gateway.agent[0].tags["Environment"] == "test"
    )
    error_message = "Caller tags must reach every taggable AgentCore resource."
  }

  assert {
    condition = jsonencode(jsondecode(aws_iam_role.runtime.assume_role_policy)) == jsonencode({
      Version = "2012-10-17"
      Statement = [{
        Effect = "Allow"
        Action = ["sts:AssumeRole"]
        Principal = {
          Service = ["bedrock-agentcore.amazonaws.com"]
        }
        Condition = {
          StringEquals = {
            "aws:SourceAccount" = "aws"
          }
          ArnLike = {
            "aws:SourceArn" = "arn:aws:bedrock-agentcore:us-east-2:aws:runtime/*"
          }
        }
      }]
    })
    error_message = "The runtime role trust must be limited to AgentCore in this account."
  }

  assert {
    condition = jsonencode(jsondecode(aws_iam_role.gateway[0].assume_role_policy)) == jsonencode({
      Version = "2012-10-17"
      Statement = [{
        Effect = "Allow"
        Action = ["sts:AssumeRole"]
        Principal = {
          Service = ["bedrock-agentcore.amazonaws.com"]
        }
        Condition = {
          StringEquals = {
            "aws:SourceAccount" = "aws"
          }
          ArnLike = {
            "aws:SourceArn" = "arn:aws:bedrock-agentcore:us-east-2:aws:gateway/*"
          }
        }
      }]
    })
    error_message = "The gateway role trust must be limited to AgentCore gateways in this account."
  }

  assert {
    condition = jsonencode(jsondecode(aws_iam_role_policy.runtime.policy)) == jsonencode({
      Version = "2012-10-17"
      Statement = [
        {
          Effect   = "Allow"
          Action   = ["ecr:BatchGetImage", "ecr:GetDownloadUrlForLayer"]
          Resource = ["arn:aws:ecr:us-east-2:${format("%012d", 0)}:repository/example-agent"]
        },
        {
          Effect   = "Allow"
          Action   = ["ecr:GetAuthorizationToken"]
          Resource = ["*"]
        },
        {
          Effect = "Allow"
          Action = [
            "logs:CreateLogGroup",
            "logs:DescribeLogStreams",
            "logs:PutResourcePolicy",
          ]
          Resource = ["arn:aws:logs:us-east-2:aws:log-group:/aws/bedrock-agentcore/runtimes/example_runtime-*"]
        },
        {
          Effect   = "Allow"
          Action   = ["logs:DescribeLogGroups"]
          Resource = ["arn:aws:logs:us-east-2:aws:log-group:*"]
        },
        {
          Effect   = "Allow"
          Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
          Resource = ["arn:aws:logs:us-east-2:aws:log-group:/aws/bedrock-agentcore/runtimes/example_runtime-*:log-stream:*"]
        },
        {
          Effect = "Allow"
          Action = [
            "xray:GetSamplingRules",
            "xray:GetSamplingTargets",
            "xray:PutTelemetryRecords",
            "xray:PutTraceSegments",
          ]
          Resource = ["*"]
        },
        {
          Effect   = "Allow"
          Action   = ["cloudwatch:PutMetricData"]
          Resource = ["*"]
          Condition = {
            StringEquals = {
              "cloudwatch:namespace" = "bedrock-agentcore"
            }
          }
        },
      ]
    })
    error_message = "The runtime role policy must contain only the exact image, log, metric, and trace permissions."
  }
}

run "plans_the_no_governance_discovery_posture" {
  command = plan

  variables {
    gateway = {
      authorizer_type = "NONE"
      targets = {
        tools = {
          endpoint = "https://tools.example.invalid/mcp"
        }
      }
    }
  }

  assert {
    condition     = aws_bedrockagentcore_gateway.agent[0].authorizer_type == "NONE"
    error_message = "The no-governance fixture must expose the missing-authorizer finding."
  }

  assert {
    condition     = length(aws_bedrockagentcore_gateway.agent[0].interceptor_configuration) == 0
    error_message = "The no-governance fixture must expose the missing-interceptor finding."
  }

  assert {
    condition     = length(aws_bedrockagentcore_gateway.agent[0].policy_engine_configuration) == 0
    error_message = "The no-governance fixture must expose the missing-policy-engine finding."
  }

  assert {
    condition = alltrue([
      for filename in fileset(path.module, "*.tf") :
      !strcontains(file("${path.module}/${filename}"), "resource \"aws_bedrockagentcore_resource_policy\"")
    ])
    error_message = "The plain agent kit must leave the runtime resource policy absent for discovery."
  }

  assert {
    condition     = length(aws_bedrockagentcore_gateway_target.mcp_server) == 1
    error_message = "The no-governance fixture must still include its configured target."
  }

  assert {
    condition     = output.target_ids["tools"] == aws_bedrockagentcore_gateway_target.mcp_server["tools"].target_id
    error_message = "Target identifiers must be keyed by the caller's target name."
  }
}

run "grants_only_configured_inference_access" {
  command = plan

  variables {
    inference_resource_arn = "arn:aws:bedrock:us-east-2::foundation-model/example-model"
  }

  assert {
    condition = length([
      for statement in jsondecode(aws_iam_role_policy.runtime.policy).Statement : statement
      if try(
        statement.Effect == "Allow" &&
        statement.Action == ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"] &&
        statement.Resource == [var.inference_resource_arn],
        false,
      )
    ]) == 1
    error_message = "The runtime role must grant only the configured inference resource the two model invocation actions."
  }
}

run "supports_custom_jwt_and_optional_governance_attachments" {
  command = plan

  variables {
    gateway = {
      authorizer_type = "CUSTOM_JWT"
      custom_jwt_authorizer = {
        discovery_url     = "https://issuer.example.invalid/.well-known/openid-configuration"
        allowed_audiences = ["example-audience"]
      }
      interceptor = {
        lambda_arn = "arn:aws:lambda:us-east-2:aws:function:example-interceptor"
      }
      policy_engine = {
        arn  = "arn:aws:bedrock-agentcore:us-east-2:aws:policy-engine/example"
        mode = "ENFORCE"
      }
    }
  }

  assert {
    condition = (
      aws_bedrockagentcore_gateway.agent[0].authorizer_type == "CUSTOM_JWT" &&
      aws_bedrockagentcore_gateway.agent[0].authorizer_configuration[0].custom_jwt_authorizer[0].discovery_url == "https://issuer.example.invalid/.well-known/openid-configuration"
    )
    error_message = "Custom JWT settings must be passed to the gateway."
  }

  assert {
    condition = (
      length(aws_bedrockagentcore_gateway.agent[0].interceptor_configuration) == 1 &&
      contains(aws_bedrockagentcore_gateway.agent[0].interceptor_configuration[0].interception_points, "REQUEST")
    )
    error_message = "An optional interceptor must attach at the request point by default."
  }

  assert {
    condition     = aws_bedrockagentcore_gateway.agent[0].policy_engine_configuration[0].mode == "ENFORCE"
    error_message = "An optional policy engine must preserve its enforcement mode."
  }

  assert {
    condition = jsonencode(jsondecode(aws_iam_role_policy.gateway_interceptor[0].policy)) == jsonencode({
      Version = "2012-10-17"
      Statement = [{
        Effect   = "Allow"
        Action   = ["lambda:InvokeFunction"]
        Resource = ["arn:aws:lambda:us-east-2:aws:function:example-interceptor"]
      }]
    })
    error_message = "The optional interceptor permission must name only its Lambda function."
  }
}

run "can_omit_the_gateway" {
  command = plan

  variables {
    gateway = null
  }

  assert {
    condition     = length(aws_bedrockagentcore_gateway.agent) == 0 && length(aws_bedrockagentcore_gateway_target.mcp_server) == 0
    error_message = "A null gateway must omit the gateway and all targets."
  }

  assert {
    condition     = output.gateway_id == null && output.gateway_url == null && output.target_ids == {}
    error_message = "Optional gateway outputs must be null or empty when the gateway is omitted."
  }
}

run "supports_vpc_networking" {
  command = plan

  variables {
    network = {
      mode               = "VPC"
      subnet_ids         = ["subnet-example"]
      security_group_ids = ["sg-example"]
      registry_path = {
        vpc_id                      = "vpc-example"
        endpoint_security_group_ids = ["sg-endpoint-example"]
        route_table_ids             = ["rtb-example"]
      }
    }
  }

  assert {
    condition = (
      aws_bedrockagentcore_agent_runtime.agent.network_configuration[0].network_mode == "VPC" &&
      toset(aws_bedrockagentcore_agent_runtime.agent.network_configuration[0].network_mode_config[0].subnets) == toset(["subnet-example"]) &&
      toset(aws_bedrockagentcore_agent_runtime.agent.network_configuration[0].network_mode_config[0].security_groups) == toset(["sg-example"])
    )
    error_message = "VPC mode must preserve the supplied subnets and security groups."
  }

  assert {
    condition = (
      toset([for endpoint in aws_vpc_endpoint.registry_interface : endpoint.service_name]) == toset([
        "com.amazonaws.us-east-2.ecr.api",
        "com.amazonaws.us-east-2.ecr.dkr",
        "com.amazonaws.us-east-2.logs",
      ]) &&
      alltrue([
        for endpoint in aws_vpc_endpoint.registry_interface :
        endpoint.vpc_endpoint_type == "Interface" &&
        endpoint.vpc_id == "vpc-example" &&
        toset(endpoint.subnet_ids) == toset(["subnet-example"]) &&
        toset(endpoint.security_group_ids) == toset(["sg-endpoint-example"]) &&
        endpoint.private_dns_enabled
      ]) &&
      aws_vpc_endpoint.registry_s3[0].service_name == "com.amazonaws.us-east-2.s3" &&
      aws_vpc_endpoint.registry_s3[0].vpc_endpoint_type == "Gateway" &&
      toset(aws_vpc_endpoint.registry_s3[0].route_table_ids) == toset(["rtb-example"])
    )
    error_message = "VPC mode must create the Runtime registry path by default."
  }

  assert {
    condition = length(regexall(
      "resource\\s+\"aws_bedrockagentcore_agent_runtime\"\\s+\"agent\"\\s+\\{.*depends_on\\s*=\\s*\\[[^]]*aws_vpc_endpoint\\.registry_interface[^]]*aws_vpc_endpoint\\.registry_s3",
      replace(file("${path.module}/main.tf"), "\n", " ")
    )) == 1
    error_message = "Runtime creation must wait for its registry endpoints before retrieving the image."
  }
}

run "uses_an_existing_vpc_registry_path" {
  command = plan

  variables {
    network = {
      mode               = "VPC"
      subnet_ids         = ["subnet-example"]
      security_group_ids = ["sg-example"]
      registry_path = {
        mode = "existing"
      }
    }
  }

  assert {
    condition = (
      length(aws_vpc_endpoint.registry_interface) == 0 &&
      length(aws_vpc_endpoint.registry_s3) == 0
    )
    error_message = "Existing registry-path mode must not create overlapping VPC endpoints."
  }
}

run "refuses_registry_path_creation_without_coordinates" {
  command = plan

  variables {
    network = {
      mode               = "VPC"
      subnet_ids         = ["subnet-example"]
      security_group_ids = ["sg-example"]
      registry_path = {
        mode = "create"
      }
    }
  }

  expect_failures = [var.network]
}

run "attaches_an_optional_runtime_authorizer_for_external_governance" {
  command = plan

  variables {
    runtime_environment = {
      HYPERSHELL_GATEWAY_URL = "https://gateway.example.invalid"
    }
    runtime_authorizer = {
      discovery_url = "https://issuer.example.invalid/.well-known/openid-configuration"
      audience      = "example-runtime"
    }
  }

  assert {
    condition = (
      length(aws_bedrockagentcore_agent_runtime.agent.authorizer_configuration) == 1 &&
      aws_bedrockagentcore_agent_runtime.agent.authorizer_configuration[0].custom_jwt_authorizer[0].discovery_url == var.runtime_authorizer.discovery_url &&
      toset(aws_bedrockagentcore_agent_runtime.agent.authorizer_configuration[0].custom_jwt_authorizer[0].allowed_audience) == toset([var.runtime_authorizer.audience]) &&
      contains(aws_bedrockagentcore_agent_runtime.agent.request_header_configuration[0].request_header_allowlist, "Authorization")
    )
    error_message = "The kit owner must be able to apply an optional Runtime JWT authorizer without transferring Runtime ownership."
  }

  assert {
    condition     = aws_bedrockagentcore_agent_runtime.agent.environment_variables == var.runtime_environment
    error_message = "The kit owner must preserve caller-supplied Runtime environment settings."
  }
}

run "allowlists_an_optional_runtime_handoff_header_without_changing_inbound_auth" {
  command = plan

  variables {
    runtime_request_header_allowlist = [
      "X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token",
    ]
  }

  assert {
    condition = (
      length(aws_bedrockagentcore_agent_runtime.agent.authorizer_configuration) == 0 &&
      toset(aws_bedrockagentcore_agent_runtime.agent.request_header_configuration[0].request_header_allowlist) == toset(var.runtime_request_header_allowlist) &&
      aws_bedrockagentcore_agent_runtime_endpoint.agent.agent_runtime_version == aws_bedrockagentcore_agent_runtime.agent.agent_runtime_version
    )
    error_message = "A closure must forward its run-token header through the Runtime version served by the named endpoint without changing inbound authentication."
  }
}

run "refuses_custom_jwt_without_configuration" {
  command = plan

  variables {
    gateway = {
      authorizer_type = "CUSTOM_JWT"
    }
  }

  expect_failures = [var.gateway]
}

run "refuses_unknown_authorizer_type" {
  command = plan

  variables {
    gateway = {
      authorizer_type = "UNKNOWN"
    }
  }

  expect_failures = [var.gateway]
}

run "refuses_jwt_configuration_for_a_non_jwt_authorizer" {
  command = plan

  variables {
    gateway = {
      authorizer_type = "AWS_IAM"
      custom_jwt_authorizer = {
        discovery_url = "https://issuer.example.invalid/.well-known/openid-configuration"
      }
    }
  }

  expect_failures = [var.gateway]
}

run "refuses_an_empty_interceptor_arn" {
  command = plan

  variables {
    gateway = {
      interceptor = {
        lambda_arn = ""
      }
    }
  }

  expect_failures = [var.gateway]
}

run "refuses_an_invalid_interception_point" {
  command = plan

  variables {
    gateway = {
      interceptor = {
        lambda_arn          = "arn:aws:lambda:us-east-2:aws:function:example-interceptor"
        interception_points = ["BEFORE"]
      }
    }
  }

  expect_failures = [var.gateway]
}

run "refuses_an_invalid_policy_engine_mode" {
  command = plan

  variables {
    gateway = {
      policy_engine = {
        arn  = "arn:aws:bedrock-agentcore:us-east-2:aws:policy-engine/example"
        mode = "INVALID"
      }
    }
  }

  expect_failures = [var.gateway]
}

run "refuses_a_hyphenated_name_prefix" {
  command = plan

  variables {
    name_prefix = "invalid-name"
  }

  expect_failures = [var.name_prefix]
}

run "refuses_a_name_prefix_that_overflows_the_endpoint_name" {
  command = plan

  variables {
    name_prefix = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  }

  expect_failures = [var.name_prefix]
}

run "refuses_consecutive_underscores_in_a_name_prefix" {
  command = plan

  variables {
    name_prefix = "valid__name"
  }

  expect_failures = [var.name_prefix]
}

run "refuses_a_trailing_underscore_in_a_name_prefix" {
  command = plan

  variables {
    name_prefix = "valid_"
  }

  expect_failures = [var.name_prefix]
}

run "accepts_an_underscore_in_a_valid_name_prefix" {
  command = plan

  variables {
    name_prefix = "valid_name"
    gateway     = null
  }

  assert {
    condition = (
      aws_bedrockagentcore_agent_runtime.agent.agent_runtime_name == "valid_name_runtime" &&
      aws_bedrockagentcore_agent_runtime_endpoint.agent.name == "valid_name_endpoint"
    )
    error_message = "The Runtime and endpoint must receive valid names derived from the prefix."
  }
}
