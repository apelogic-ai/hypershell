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

  override_resource {
    target = aws_lambda_function.interceptor
    values = {
      arn = "arn:aws:lambda:us-east-2:aws:function:interceptor"
    }
  }

  override_resource {
    target = aws_iam_role.governor
    values = {
      arn = "arn:aws:iam::aws:role/example-governor-role"
    }
  }

  override_resource {
    target = aws_cloudwatch_log_group.interceptor
    values = {
      arn = "arn:aws:logs:us-east-2:aws:log-group:/aws/lambda/interceptor"
    }
  }

  override_resource {
    target = aws_cloudwatch_log_group.governor
    values = {
      arn = "arn:aws:logs:us-east-2:aws:log-group:/aws/lambda/governor"
    }
  }

  override_resource {
    target = aws_cloudwatch_log_group.tool_target
    values = {
      arn = "arn:aws:logs:us-east-2:aws:log-group:/aws/lambda/tool-target"
    }
  }

  override_resource {
    target = aws_lambda_function.tool_target
    values = {
      arn = "arn:aws:lambda:us-east-2:aws:function:tool-target"
    }
  }

  override_resource {
    target = aws_bedrockagentcore_agent_runtime.agent
    values = {
      agent_runtime_arn = "arn:aws:bedrock-agentcore:us-east-2:aws:runtime/example"
      agent_runtime_id  = "runtime-example"
    }
  }

  override_resource {
    target = aws_bedrockagentcore_gateway.tools
    values = {
      gateway_arn = "arn:aws:bedrock-agentcore:us-east-2:aws:gateway/example"
      gateway_id  = "gateway-example"
      gateway_url = "https://gateway.example.invalid"
    }
  }
}

variables {
  aws_region = "us-east-2"

  names = {
    gateway               = "example-gateway"
    gateway_role          = "example-gateway-role"
    gateway_policy        = "example-gateway-policy"
    gateway_target        = "example-tool-target"
    runtime               = "example_runtime"
    runtime_role          = "example-runtime-role"
    runtime_policy        = "example-runtime-policy"
    interceptor_function  = "example-interceptor"
    interceptor_role      = "example-interceptor-role"
    interceptor_policy    = "example-interceptor-policy"
    interceptor_log_group = "/aws/lambda/example-interceptor"
    governor_function     = "example-governor"
    governor_role         = "example-governor-role"
    governor_policy       = "example-governor-policy"
    governor_log_group    = "/aws/lambda/example-governor"
    tool_function         = "example-tool-function"
    tool_role             = "example-tool-role"
    tool_policy           = "example-tool-policy"
    tool_log_group        = "/aws/lambda/example-tool-function"
  }

  interceptor_artifact = {
    filename                = "fixtures/interceptor.zip"
    source_code_hash        = "fixture-interceptor-hash"
    code_signing_config_arn = "arn:aws:lambda:us-east-2:aws:code-signing-config:csc-example"
    handler                 = "bootstrap"
    runtime                 = "provided.al2023"
  }

  governor_artifact = {
    filename         = "fixtures/governor.zip"
    source_code_hash = "fixture-governor-hash"
    handler          = "bootstrap"
    runtime          = "provided.al2023"
  }

  tool_artifact = {
    filename         = "fixtures/tool.zip"
    source_code_hash = "fixture-tool-hash"
    handler          = "index.handler"
    runtime          = "nodejs24.x"
    architecture     = "arm64"
  }

  durable_execution = {
    execution_timeout = 3600
    retention_period  = 7
  }

  runtime = {
    container_uri      = "registry.example.invalid/runtime:fixture"
    ecr_repository_arn = "arn:aws:ecr:us-east-2:aws:repository/runtime"
    model_arns         = ["arn:aws:bedrock:us-east-2::foundation-model/example"]
  }

  governor_invoke_runtime = true
  gateway_authorizer_type = "AWS_IAM"

  tools = [
    {
      name        = "example_allowed_tool"
      description = "Fixture tool for an allowed request."
      input_properties = [
        {
          name        = "value"
          type        = "string"
          description = "Generic fixture input."
          required    = false
        }
      ]
    },
    {
      name        = "example_refused_tool"
      description = "Fixture tool for a refused request."
      input_properties = [
        {
          name        = "value"
          type        = "string"
          description = "Generic fixture input."
          required    = false
        }
      ]
    }
  ]
}

run "plans_smallest_agentcore_path" {
  command = plan

  assert {
    condition     = contains(aws_lambda_function.interceptor.architectures, "arm64")
    error_message = "The request interceptor must use arm64."
  }

  assert {
    condition     = contains(aws_lambda_function.governor.architectures, "arm64")
    error_message = "The Governor must use arm64."
  }

  assert {
    condition     = aws_lambda_function.interceptor.runtime == var.interceptor_artifact.runtime && aws_lambda_function.interceptor.handler == var.interceptor_artifact.handler
    error_message = "The interceptor runtime and handler must come from artifact inputs."
  }

  assert {
    condition     = aws_lambda_function.governor.runtime == var.governor_artifact.runtime && aws_lambda_function.governor.handler == var.governor_artifact.handler
    error_message = "The Governor runtime and handler must come from artifact inputs."
  }

  assert {
    condition     = length(aws_lambda_function.governor.durable_config) == 1
    error_message = "The Governor must be configured as a durable Lambda function."
  }

  assert {
    condition     = aws_lambda_function.interceptor.code_signing_config_arn == var.interceptor_artifact.code_signing_config_arn
    error_message = "The interceptor must enforce Lambda code signing."
  }

  assert {
    condition     = aws_bedrockagentcore_gateway.tools.protocol_type == "MCP"
    error_message = "The tool Gateway must use MCP."
  }

  assert {
    condition     = length(aws_bedrockagentcore_gateway.tools.interceptor_configuration) == 1 && length(aws_bedrockagentcore_gateway.tools.interceptor_configuration[0].interception_points) == 1 && contains(aws_bedrockagentcore_gateway.tools.interceptor_configuration[0].interception_points, "REQUEST")
    error_message = "The Gateway must have exactly one REQUEST interception point."
  }

  assert {
    condition     = length(aws_bedrockagentcore_gateway.tools.policy_engine_configuration) == 0
    error_message = "Policy engine attachment must be off by default."
  }

  assert {
    condition     = length(aws_bedrockagentcore_gateway_target.tools.target_configuration[0].mcp[0].lambda[0].tool_schema[0].inline_payload) == length(var.tools)
    error_message = "The target must expose every variable-defined tool."
  }

  assert {
    condition = alltrue([
      for tool in aws_bedrockagentcore_gateway_target.tools.target_configuration[0].mcp[0].lambda[0].tool_schema[0].inline_payload :
      length(tool.input_schema[0].property) == 1
    ])
    error_message = "Each tool input schema must come from variables."
  }
}

run "scopes_runtime_iam" {
  command = plan

  assert {
    condition = !contains(
      flatten([for statement in jsondecode(aws_iam_role_policy.runtime.policy).Statement : statement.Action]),
      "bedrock-agentcore:UpdateGateway"
    )
    error_message = "The Runtime role must never be able to update the Gateway."
  }

  assert {
    condition = !contains(
      flatten([for statement in jsondecode(aws_iam_role_policy.interceptor.policy).Statement : statement.Action]),
      "lambda:InvokeFunction"
    )
    error_message = "The interceptor must not receive an unsettled Lambda invocation permission."
  }

  assert {
    condition = alltrue([
      for policy in [
        aws_iam_role_policy.runtime.policy,
        aws_iam_role_policy.governor.policy,
        aws_iam_role_policy.interceptor.policy,
        aws_iam_role_policy.tool_target.policy,
        aws_iam_role_policy.gateway.policy,
        ] : !contains(
        flatten([for statement in jsondecode(policy).Statement : statement.Action]),
        "bedrock-agentcore:UpdateGateway"
      )
    ])
    error_message = "No execution or Gateway service role may update the Gateway."
  }

  assert {
    condition = alltrue([
      for policy in [
        aws_iam_role_policy.runtime.policy,
        aws_iam_role_policy.governor.policy,
        aws_iam_role_policy.interceptor.policy,
        aws_iam_role_policy.tool_target.policy,
        aws_iam_role_policy.gateway.policy,
        ] : !contains(
        flatten([for statement in jsondecode(policy).Statement : statement.Action]),
        "bedrock-agentcore:*"
      )
    ])
    error_message = "No execution or Gateway service role may use an AgentCore wildcard action."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_role_policy.runtime.policy).Statement :
      statement.Resource == [aws_bedrockagentcore_gateway.tools.gateway_arn]
      if contains(statement.Action, "bedrock-agentcore:InvokeGateway")
    ])
    error_message = "The Runtime role must scope InvokeGateway to this Gateway."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_role_policy.governor.policy).Statement :
      statement.Resource == [aws_bedrockagentcore_agent_runtime.agent.agent_runtime_arn]
      if contains(statement.Action, "bedrock-agentcore:InvokeAgentRuntime")
    ])
    error_message = "The Governor role must scope InvokeAgentRuntime to this Runtime."
  }

  assert {
    condition = !contains(
      flatten([for statement in jsondecode(aws_iam_role_policy.runtime.policy).Statement : statement.Action]),
      "bedrock-agentcore:*"
    )
    error_message = "The Runtime role must not contain an AgentCore wildcard action."
  }

  assert {
    condition = alltrue([
      for statement in jsondecode(aws_iam_role_policy.runtime.policy).Statement :
      !anytrue([for action in statement.Action : startswith(action, "bedrock-agentcore:")]) ||
      alltrue([for resource in statement.Resource : resource != "*"])
    ])
    error_message = "Every AgentCore action in the Runtime role must use a concrete resource ARN."
  }
}

run "denies_direct_runtime_invocation" {
  command = plan

  assert {
    condition     = aws_bedrockagentcore_resource_policy.runtime.resource_arn == aws_bedrockagentcore_agent_runtime.agent.agent_runtime_arn
    error_message = "The invocation boundary must attach to this Runtime and all of its endpoints."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_bedrockagentcore_resource_policy.runtime.policy).Statement : statement
      if statement.Effect == "Deny" &&
      statement.Action == "bedrock-agentcore:InvokeAgentRuntime*" &&
      statement.Principal == "*" &&
      statement.Resource == aws_bedrockagentcore_agent_runtime.agent.agent_runtime_arn &&
      statement.Condition.ArnNotEquals["aws:PrincipalArn"] == aws_iam_role.governor.arn
    ]) != null
    error_message = "The Runtime must deny every invocation action unless the principal is the Governor role."
  }
}

run "omits_unsettled_runtime_permissions" {
  command = plan

  variables {
    governor_invoke_runtime = false
    gateway_authorizer_type = "NONE"
    runtime = {
      container_uri      = "registry.example.invalid/runtime:fixture"
      ecr_repository_arn = "arn:aws:ecr:us-east-2:aws:repository/runtime"
      model_arns         = []
    }
  }

  assert {
    condition = !contains(
      flatten([for statement in jsondecode(aws_iam_role_policy.governor.policy).Statement : statement.Action]),
      "bedrock-agentcore:InvokeAgentRuntime"
    )
    error_message = "The Governor Runtime permission must be omitted when its contract is disabled."
  }

  assert {
    condition = !contains(
      flatten([for statement in jsondecode(aws_iam_role_policy.runtime.policy).Statement : statement.Action]),
      "bedrock-agentcore:InvokeGateway"
    )
    error_message = "Gateway invocation permission must be omitted when IAM inbound auth is not selected."
  }

  assert {
    condition = !contains(
      flatten([for statement in jsondecode(aws_iam_role_policy.runtime.policy).Statement : statement.Action]),
      "bedrock:InvokeModel"
    )
    error_message = "Model invocation permissions must be omitted when no model ARNs are supplied."
  }
}

run "scopes_gateway_invocation" {
  command = plan

  assert {
    condition = sort([
      for resource in jsondecode(aws_iam_role_policy.gateway.policy).Statement[0].Resource : resource
      ]) == sort([
      aws_lambda_function.interceptor.arn,
      aws_lambda_function.tool_target.arn,
    ])
    error_message = "The Gateway role may invoke only the interceptor and tool target Lambdas."
  }
}

run "attaches_optional_policy_engine" {
  command = plan

  variables {
    policy_engine = {
      arn  = "arn:aws:bedrock-agentcore:us-east-2:aws:policy-engine/example"
      mode = "ENFORCE"
    }
  }

  assert {
    condition     = length(aws_bedrockagentcore_gateway.tools.policy_engine_configuration) == 1
    error_message = "A supplied policy engine must be attached."
  }
}

run "refuses_unsigned_interceptor" {
  command = plan

  variables {
    interceptor_artifact = {
      filename                = "fixtures/interceptor.zip"
      source_code_hash        = "fixture-interceptor-hash"
      code_signing_config_arn = ""
      handler                 = "bootstrap"
      runtime                 = "provided.al2023"
    }
  }

  expect_failures = [var.interceptor_artifact]
}

run "refuses_invalid_policy_mode" {
  command = plan

  variables {
    policy_engine = {
      arn  = "arn:aws:bedrock-agentcore:us-east-2:aws:policy-engine/example"
      mode = "INVALID"
    }
  }

  expect_failures = [var.policy_engine]
}

run "refuses_empty_tool_list" {
  command = plan

  variables {
    tools = []
  }

  expect_failures = [var.tools]
}

run "refuses_non_governor_runtime_invoker" {
  command = plan

  override_resource {
    target = aws_iam_role.governor
    values = {
      arn = "arn:aws:iam::aws:role/different-role"
    }
  }

  expect_failures = [aws_bedrockagentcore_resource_policy.runtime]
}

run "refuses_duplicate_tool_names" {
  command = plan

  variables {
    tools = [
      {
        name             = "duplicate_tool"
        description      = "First fixture."
        input_properties = []
      },
      {
        name             = "duplicate_tool"
        description      = "Second fixture."
        input_properties = []
      }
    ]
  }

  expect_failures = [var.tools]
}
