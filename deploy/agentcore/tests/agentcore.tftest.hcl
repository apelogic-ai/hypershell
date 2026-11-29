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
    target = aws_cloudwatch_log_group.governor_bootstrap
    values = {
      arn = "arn:aws:logs:us-east-2:aws:log-group:/aws/lambda/governor-bootstrap"
    }
  }

  override_resource {
    target = aws_lambda_function.governor_bootstrap
    values = {
      arn = "arn:aws:lambda:us-east-2:aws:function:governor-bootstrap"
    }
  }

  override_resource {
    target = aws_cloudwatch_log_group.governor_renewal
    values = {
      arn = "arn:aws:logs:us-east-2:aws:log-group:/aws/lambda/governor-renewal"
    }
  }

  override_resource {
    target = aws_lambda_function.governor_renewal
    values = {
      arn = "arn:aws:lambda:us-east-2:aws:function:governor-renewal"
    }
  }

  override_resource {
    target = aws_cloudwatch_event_rule.governor_renewal
    values = {
      arn = "arn:aws:events:us-east-2:aws:rule/governor-renewal"
    }
  }

  override_resource {
    target = aws_cloudwatch_log_group.tool_target
    values = {
      arn = "arn:aws:logs:us-east-2:aws:log-group:/aws/lambda/tool-target"
    }
  }

  override_resource {
    target = aws_dynamodb_table.authority
    values = {
      arn  = "arn:aws:dynamodb:us-east-2:aws:table/example-authority"
      name = "example-authority"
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
    gateway                      = "example-gateway"
    gateway_role                 = "example-gateway-role"
    gateway_policy               = "example-gateway-policy"
    gateway_target               = "example-tool-target"
    authority_table              = "example-authority"
    runtime                      = "example_runtime"
    runtime_role                 = "example-runtime-role"
    runtime_policy               = "example-runtime-policy"
    interceptor_function         = "example-interceptor"
    interceptor_role             = "example-interceptor-role"
    interceptor_policy           = "example-interceptor-policy"
    interceptor_log_group        = "/aws/lambda/example-interceptor"
    governor_function            = "example-governor"
    governor_role                = "example-governor-role"
    governor_policy              = "example-governor-policy"
    governor_log_group           = "/aws/lambda/example-governor"
    governor_bootstrap_function  = "example-governor-bootstrap"
    governor_bootstrap_role      = "example-governor-bootstrap-role"
    governor_bootstrap_policy    = "example-governor-bootstrap-policy"
    governor_bootstrap_log_group = "/aws/lambda/example-governor-bootstrap"
    governor_renewal_function    = "example-governor-renewal"
    governor_renewal_role        = "example-governor-renewal-role"
    governor_renewal_policy      = "example-governor-renewal-policy"
    governor_renewal_log_group   = "/aws/lambda/example-governor-renewal"
    governor_renewal_schedule    = "example-governor-renewal"
    tool_function                = "example-tool-function"
    tool_role                    = "example-tool-role"
    tool_policy                  = "example-tool-policy"
    tool_log_group               = "/aws/lambda/example-tool-function"
  }

  interceptor_artifact = {
    filename                = "fixtures/hypershell-agentcore-interceptor.zip"
    source_code_hash        = "fixture-interceptor-hash"
    code_signing_config_arn = "arn:aws:lambda:us-east-2:aws:code-signing-config:csc-example"
    handler                 = "bootstrap"
    runtime                 = "provided.al2023"
  }

  governor_artifact = {
    filename         = "fixtures/hypershell-agentcore-governor.zip"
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

  governor_invoke_runtime           = true
  governor_renewal_interval_minutes = 5

  handler_contract = {
    backend_id       = "example-backend"
    backend_identity = "example-backend-identity"
    authority_keys   = "fixture-authority-keys"
    api_url          = "https://api.example.invalid"
  }

  governor_credential_secret = {
    secret_arn  = "arn:aws:secretsmanager:us-east-2:aws:secret:example-governor"
    kms_key_arn = "arn:aws:kms:us-east-2:aws:key/example"
  }

  run_token_authorizer = {
    discovery_url     = "https://issuer.example.invalid/.well-known/openid-configuration"
    allowed_audiences = ["example-audience"]
  }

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
    condition     = aws_bedrockagentcore_gateway.tools.authorizer_type == "CUSTOM_JWT"
    error_message = "The tool Gateway must authenticate the run token with its JWT authorizer."
  }

  assert {
    condition     = aws_bedrockagentcore_gateway.tools.authorizer_configuration[0].custom_jwt_authorizer[0].discovery_url == var.run_token_authorizer.discovery_url && toset(aws_bedrockagentcore_gateway.tools.authorizer_configuration[0].custom_jwt_authorizer[0].allowed_audience) == toset(var.run_token_authorizer.allowed_audiences)
    error_message = "The Gateway JWT authorizer must use the configured discovery URL and audiences."
  }

  assert {
    condition     = length(aws_bedrockagentcore_gateway.tools.interceptor_configuration) == 1 && length(aws_bedrockagentcore_gateway.tools.interceptor_configuration[0].interception_points) == 1 && contains(aws_bedrockagentcore_gateway.tools.interceptor_configuration[0].interception_points, "REQUEST")
    error_message = "The Gateway must have exactly one REQUEST interception point."
  }

  assert {
    condition     = aws_bedrockagentcore_gateway.tools.interceptor_configuration[0].input_configuration[0].pass_request_headers
    error_message = "The Gateway must pass the verified run-token header to the REQUEST interceptor."
  }

  assert {
    condition     = contains(aws_bedrockagentcore_agent_runtime.agent.request_header_configuration[0].request_header_allowlist, "X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token")
    error_message = "The Runtime must accept the custom run-token handoff header."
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

run "wires_held_authority" {
  command = plan

  assert {
    condition = aws_dynamodb_table.authority.hash_key == "run_id" && one([
      for attribute in aws_dynamodb_table.authority.attribute : attribute
      if attribute.name == "run_id" && attribute.type == "S"
    ]) != null
    error_message = "Held authority must be keyed by the string run_id."
  }

  assert {
    condition     = aws_dynamodb_table.authority.ttl[0].enabled && aws_dynamodb_table.authority.ttl[0].attribute_name == "expires_at"
    error_message = "Held authority must expire through the expires_at TTL field."
  }

  assert {
    condition = (
      length(aws_lambda_function.interceptor.environment[0].variables) == 3 &&
      aws_lambda_function.interceptor.environment[0].variables["HYPERSHELL_AUTHORITY_KEYS"] == var.handler_contract.authority_keys &&
      aws_lambda_function.interceptor.environment[0].variables["HYPERSHELL_AUTHORITY_TABLE"] == aws_dynamodb_table.authority.name &&
      aws_lambda_function.interceptor.environment[0].variables["HYPERSHELL_BACKEND_ID"] == var.handler_contract.backend_id
    )
    error_message = "The interceptor must receive only its approved authority inputs."
  }

  assert {
    condition = (
      length(aws_lambda_function.governor.environment[0].variables) == 5 &&
      aws_lambda_function.governor.environment[0].variables["HYPERSHELL_API_URL"] == var.handler_contract.api_url &&
      aws_lambda_function.governor.environment[0].variables["HYPERSHELL_AUTHORITY_TABLE"] == aws_dynamodb_table.authority.name &&
      aws_lambda_function.governor.environment[0].variables["HYPERSHELL_RUNTIME_ARN"] == aws_bedrockagentcore_agent_runtime.agent.agent_runtime_arn &&
      aws_lambda_function.governor.environment[0].variables["HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN"] == var.governor_credential_secret.secret_arn &&
      aws_lambda_function.governor.environment[0].variables["HYPERSHELL_BACKEND_IDENTITY"] == var.handler_contract.backend_identity &&
      !contains(keys(aws_lambda_function.governor.environment[0].variables), "HYPERSHELL_GOVERNOR_CREDENTIAL") &&
      !contains(keys(aws_lambda_function.governor.environment[0].variables), "HYPERSHELL_GOVERNOR_SESSION") &&
      !contains(keys(aws_lambda_function.governor.environment[0].variables), "HYPERSHELL_GOVERNOR_LEASE_GENERATION")
    )
    error_message = "The Governor must receive only the Runtime, API, authority table, and credential-secret coordinates."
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
      for statement in jsondecode(aws_iam_role_policy.governor.policy).Statement :
      statement.Resource == [aws_bedrockagentcore_agent_runtime.agent.agent_runtime_arn]
      if contains(statement.Action, "bedrock-agentcore:InvokeAgentRuntime*")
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

  assert {
    condition = !contains(
      flatten([for statement in jsondecode(aws_iam_role_policy.runtime.policy).Statement : statement.Action]),
      "bedrock-agentcore:InvokeGateway"
    )
    error_message = "The JWT-authenticated tool path must not grant Runtime IAM Gateway invocation."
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

run "refuses_non_governor_authority_writes" {
  command = plan

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_role_policy.governor.policy).Statement : statement
      if contains(statement.Action, "dynamodb:PutItem") && statement.Resource == [aws_dynamodb_table.authority.arn]
    ]) != null
    error_message = "Only the Governor write policy may target the authority table."
  }

  assert {
    condition = (
      alltrue([
        for statement in jsondecode(aws_iam_role_policy.governor.policy).Statement :
        !contains(statement.Resource, aws_dynamodb_table.authority.arn) || statement.Action == ["dynamodb:PutItem"]
      ]) &&
      alltrue([
        for policy in [
          aws_iam_role_policy.runtime.policy,
          aws_iam_role_policy.tool_target.policy,
          aws_iam_role_policy.gateway.policy,
          ] : alltrue([
            for statement in jsondecode(policy).Statement :
            !contains(statement.Resource, aws_dynamodb_table.authority.arn)
        ])
      ])
    )
    error_message = "No role other than the interceptor may read from the authority table, and the Governor may only write it."
  }

  assert {
    condition = alltrue([
      for policy in [
        aws_iam_role_policy.interceptor.policy,
        aws_iam_role_policy.runtime.policy,
        aws_iam_role_policy.tool_target.policy,
        aws_iam_role_policy.gateway.policy,
        ] : !contains(
        flatten([for statement in jsondecode(policy).Statement : statement.Action]),
        "dynamodb:PutItem"
      )
    ])
    error_message = "No role other than the Governor may write held authority."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_role_policy.interceptor.policy).Statement : statement
      if contains(statement.Action, "dynamodb:GetItem") && statement.Resource == [aws_dynamodb_table.authority.arn]
    ]) != null
    error_message = "The interceptor may read held authority from this table only."
  }
}

run "scopes_governor_credential_secret" {
  command = plan

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_role_policy.governor.policy).Statement : statement
      if statement.Action == ["secretsmanager:GetSecretValue"] && statement.Resource == [var.governor_credential_secret.secret_arn]
    ]) != null
    error_message = "The Governor may read only its configured credential secret."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_role_policy.governor_bootstrap.policy).Statement : statement
      if sort(statement.Action) == sort(["secretsmanager:GetSecretValue", "secretsmanager:PutSecretValue"]) && statement.Resource == [var.governor_credential_secret.secret_arn]
    ]) != null
    error_message = "Only the bootstrap may read and replace the configured registration secret."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_role_policy.governor_renewal.policy).Statement : statement
      if statement.Action == ["secretsmanager:GetSecretValue"] && statement.Resource == [var.governor_credential_secret.secret_arn]
    ]) != null
    error_message = "The renewal function may read only the configured registration secret."
  }

  assert {
    condition = !contains(
      flatten([for statement in jsondecode(aws_iam_role_policy.governor.policy).Statement : statement.Action]),
      "secretsmanager:PutSecretValue"
    )
    error_message = "The normal Governor must not replace its registration secret."
  }

  assert {
    condition = !contains(
      flatten([for statement in jsondecode(aws_iam_role_policy.governor_renewal.policy).Statement : statement.Action]),
      "secretsmanager:PutSecretValue"
    )
    error_message = "The renewal function must not replace its registration secret."
  }

  assert {
    condition = alltrue([
      for policy in [
        aws_iam_role_policy.governor.policy,
        aws_iam_role_policy.governor_bootstrap.policy,
        aws_iam_role_policy.governor_renewal.policy,
        ] : one([
          for statement in jsondecode(policy).Statement : statement
          if statement.Action == ["kms:Decrypt"] && statement.Resource == [var.governor_credential_secret.kms_key_arn]
      ]) != null
    ])
    error_message = "Every registration-secret reader may decrypt only the configured credential key."
  }

  assert {
    condition = alltrue([
      for policy in [
        aws_iam_role_policy.interceptor.policy,
        aws_iam_role_policy.runtime.policy,
        aws_iam_role_policy.tool_target.policy,
        aws_iam_role_policy.gateway.policy,
        ] : alltrue([
          for statement in jsondecode(policy).Statement :
          !contains(statement.Resource, var.governor_credential_secret.secret_arn)
      ])
    ])
    error_message = "No role other than the Governor, bootstrap, and renewal roles may access the registration secret."
  }
}

run "bootstraps_registration_once" {
  command = plan

  assert {
    condition     = aws_lambda_function.governor_bootstrap.filename == var.governor_artifact.filename && aws_lambda_function.governor_bootstrap.runtime == var.governor_artifact.runtime && aws_lambda_function.governor_bootstrap.handler == var.governor_artifact.handler && contains(aws_lambda_function.governor_bootstrap.architectures, "arm64")
    error_message = "The one-shot bootstrap must use the Governor artifact contract."
  }

  assert {
    condition = (
      length(aws_lambda_function.governor_bootstrap.environment[0].variables) == 4 &&
      aws_lambda_function.governor_bootstrap.environment[0].variables["HYPERSHELL_API_URL"] == var.handler_contract.api_url &&
      aws_lambda_function.governor_bootstrap.environment[0].variables["HYPERSHELL_BACKEND_IDENTITY"] == var.handler_contract.backend_identity &&
      aws_lambda_function.governor_bootstrap.environment[0].variables["HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN"] == var.governor_credential_secret.secret_arn &&
      aws_lambda_function.governor_bootstrap.environment[0].variables["HYPERSHELL_GOVERNOR_MODE"] == "register"
    )
    error_message = "The bootstrap must receive only registration coordinates and register mode."
  }

  assert {
    condition     = aws_lambda_invocation.governor_bootstrap.function_name == aws_lambda_function.governor_bootstrap.function_name && aws_lambda_invocation.governor_bootstrap.lifecycle_scope == "CREATE_ONLY"
    error_message = "Registration bootstrap must run once when its invocation resource is created."
  }
}

run "schedules_lease_renewal" {
  command = plan

  assert {
    condition     = aws_lambda_function.governor_renewal.filename == var.governor_artifact.filename && aws_lambda_function.governor_renewal.runtime == var.governor_artifact.runtime && aws_lambda_function.governor_renewal.handler == var.governor_artifact.handler && contains(aws_lambda_function.governor_renewal.architectures, "arm64") && length(aws_lambda_function.governor_renewal.durable_config) == 0
    error_message = "Lease renewal must use a separate non-durable function with the Governor artifact contract."
  }

  assert {
    condition = (
      length(aws_lambda_function.governor_renewal.environment[0].variables) == 3 &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_API_URL"] == var.handler_contract.api_url &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN"] == var.governor_credential_secret.secret_arn &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_GOVERNOR_MODE"] == "renew"
    )
    error_message = "The renewal function must receive only the API, secret, and renew-mode coordinates."
  }

  assert {
    condition     = aws_cloudwatch_event_rule.governor_renewal.schedule_expression == "rate(${var.governor_renewal_interval_minutes} ${var.governor_renewal_interval_minutes == 1 ? "minute" : "minutes"})"
    error_message = "The EventBridge rule must use the configured lease-renewal interval."
  }

  assert {
    condition     = aws_cloudwatch_event_target.governor_renewal.arn == aws_lambda_function.governor_renewal.arn && aws_cloudwatch_event_target.governor_renewal.rule == aws_cloudwatch_event_rule.governor_renewal.name
    error_message = "The EventBridge target must invoke only the renewal function."
  }

  assert {
    condition     = aws_lambda_permission.governor_renewal.principal == "events.amazonaws.com" && aws_lambda_permission.governor_renewal.source_arn == aws_cloudwatch_event_rule.governor_renewal.arn
    error_message = "Only the renewal schedule may invoke the renewal function through EventBridge."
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
      filename                = "fixtures/hypershell-agentcore-interceptor.zip"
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

  override_data {
    target = data.aws_caller_identity.current
    values = {
      account_id = "different"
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
