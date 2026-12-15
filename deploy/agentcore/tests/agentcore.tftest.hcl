mock_provider "aws" {
  override_during = plan

  override_resource {
    target = aws_lambda_invocation.governor_registration
    values = {
      result = "{\"backendId\":\"example-backend\"}"
    }
  }

  override_data {
    target = data.aws_partition.current
    values = {
      dns_suffix = "amazonaws.com"
      partition  = "aws"
    }
  }

  override_data {
    target = data.aws_caller_identity.current
    values = {
      account_id = "aws"
      arn        = "arn:aws:iam::aws:role/example-deployer"
      user_id    = "example-deployer"
    }
  }

  override_data {
    target = data.aws_secretsmanager_secret.governor_credential
    values = {
      arn        = "arn:aws:secretsmanager:us-east-2:aws:secret:hypershell/governor-credential-AbCdEf"
      kms_key_id = ""
    }
  }

  override_data {
    target = data.aws_kms_public_key.run_token
    values = {
      customer_master_key_spec = "ECC_NIST_P256"
      key_usage                = "SIGN_VERIFY"
      public_key_pem           = <<-PEM
        -----BEGIN PUBLIC KEY-----
        MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE+z/bG7iz1GjWb9VCTcIhSHpFm532nI+UpnhCflE0yxhyZWfV+J0s6lB7zvndvQDoBjsuwjPyAwOjocs5Wl0Yfw==
        -----END PUBLIC KEY-----
      PEM
      signing_algorithms       = ["ECDSA_SHA_256"]
    }
  }

  override_data {
    target = data.aws_kms_public_key.connection
    values = {
      customer_master_key_spec = "RSA_4096"
      key_usage                = "ENCRYPT_DECRYPT"
      public_key_pem           = "fixture-connection-public-key"
      encryption_algorithms    = ["RSAES_OAEP_SHA_256"]
    }
  }

  override_data {
    target = data.aws_iam_session_context.current
    values = {
      issuer_arn  = "arn:aws:iam::aws:role/example-deployer"
      issuer_id   = "example-deployer"
      issuer_name = "example-deployer"
    }
  }

  override_resource {
    target = aws_lambda_function.interceptor
    values = {
      arn                           = "arn:aws:lambda:us-east-2:aws:function:example-interceptor"
      code_sha256                   = "example-code-hash"
      id                            = "example-interceptor"
      invoke_arn                    = "arn:aws:lambda:us-east-2:aws:function:example-interceptor"
      last_modified                 = "2026-11-30T00:00:00Z"
      qualified_arn                 = "arn:aws:lambda:us-east-2:aws:function:example-interceptor:1"
      qualified_invoke_arn          = "arn:aws:lambda:us-east-2:aws:function:example-interceptor:1"
      region                        = "us-east-2"
      response_streaming_invoke_arn = "arn:aws:lambda:us-east-2:aws:function:example-interceptor"
      signing_job_arn               = ""
      signing_profile_version_arn   = ""
      source_code_size              = 0
      tags_all                      = {}
      version                       = "1"
    }
  }

  override_resource {
    target = aws_lambda_alias.interceptor
    values = {
      arn              = "arn:aws:lambda:us-east-2:aws:function:example-interceptor:stable"
      function_name    = "example-interceptor"
      function_version = "1"
      id               = "arn:aws:lambda:us-east-2:aws:function:example-interceptor:stable"
      invoke_arn       = "arn:aws:apigateway:us-east-2:lambda:path/2015-03-31/functions/arn:aws:lambda:us-east-2:aws:function:example-interceptor:stable/invocations"
      name             = "stable"
    }
  }

  override_resource {
    target = aws_lambda_alias.admission
    values = {
      arn              = "arn:aws:lambda:us-east-2:aws:function:example-admission:stable"
      function_name    = "example-admission"
      function_version = "1"
      id               = "arn:aws:lambda:us-east-2:aws:function:example-admission:stable"
      invoke_arn       = "arn:aws:apigateway:us-east-2:lambda:path/2015-03-31/functions/arn:aws:lambda:us-east-2:aws:function:example-admission:stable/invocations"
      name             = "stable"
    }
  }

  override_resource {
    target = aws_iam_role.execution
    values = {
      arn = "arn:aws:iam::aws:role/example-governor-role"
    }
  }

  override_resource {
    target = aws_iam_role.interceptor_updater
    values = {
      arn  = "arn:aws:iam::aws:role/example-interceptor-updater-role"
      id   = "example-interceptor-updater-role"
      name = "example-interceptor-updater-role"
    }
  }

  override_resource {
    target = aws_cloudwatch_log_group.interceptor
    values = {
      arn                         = "arn:aws:logs:us-east-2:aws:log-group:/aws/lambda/interceptor"
      deletion_protection_enabled = false
      id                          = "example-interceptor-log-group"
      log_group_class             = "STANDARD"
      name_prefix                 = null
      region                      = "us-east-2"
      tags_all                    = {}
    }
  }

  override_resource {
    target = aws_cloudwatch_log_group.admission
    values = {
      arn = "arn:aws:logs:us-east-2:aws:log-group:/aws/lambda/admission"
    }
  }

  override_data {
    target = data.aws_subnet.connection_provisioner
    values = {
      vpc_id = "vpc-0example0provisioner"
    }
  }

  override_resource {
    target = aws_security_group.connection_provisioner
    values = {
      id = "sg-0example0function"
    }
  }

  override_resource {
    target = aws_security_group.connection_provisioner_endpoints
    values = {
      id = "sg-0example0endpoints"
    }
  }

  override_resource {
    target = aws_cloudwatch_log_group.connection_provisioner
    values = {
      arn = "arn:aws:logs:us-east-2:aws:log-group:/aws/lambda/connection-provisioner"
    }
  }

  override_resource {
    target = aws_cloudwatch_log_group.cancel
    values = {
      arn = "arn:aws:logs:us-east-2:aws:log-group:/aws/lambda/cancel"
    }
  }

  override_resource {
    target = aws_cloudwatch_log_group.governor
    values = {
      arn = "arn:aws:logs:us-east-2:aws:log-group:/aws/lambda/governor"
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
      arn                         = "arn:aws:logs:us-east-2:aws:log-group:/aws/lambda/tool-target"
      deletion_protection_enabled = false
      id                          = "example-tool-log-group"
      log_group_class             = "STANDARD"
      name_prefix                 = null
      region                      = "us-east-2"
      tags_all                    = {}
    }
  }

  override_resource {
    target = aws_dynamodb_table.authority
    values = {
      arn              = "arn:aws:dynamodb:us-east-2:aws:table/example-authority"
      id               = "example-authority"
      name             = "example-authority"
      read_capacity    = 0
      region           = "us-east-2"
      stream_arn       = ""
      stream_label     = ""
      stream_view_type = ""
      tags_all         = {}
      write_capacity   = 0
    }
  }

  override_resource {
    target = aws_dynamodb_table.grants
    values = {
      arn  = "arn:aws:dynamodb:us-east-2:aws:table/example-grants"
      id   = "example-grants"
      name = "example-grants"
    }
  }

  override_resource {
    target = aws_kms_key.run_token
    values = {
      arn    = "arn:aws:kms:us-east-2:aws:key/run-token-key"
      key_id = "run-token-key"
    }
  }

  override_resource {
    target = aws_kms_key.connection
    values = {
      arn    = "arn:aws:kms:us-east-2:aws:key/0b9c1f6e-7a2d-4c35-9e8f-1a2b3c4d5e6f"
      key_id = "0b9c1f6e-7a2d-4c35-9e8f-1a2b3c4d5e6f"
    }
  }

  override_resource {
    target = aws_s3_bucket.run_token_issuer
    values = {
      arn                         = "arn:aws:s3:::example-run-token-issuer"
      bucket                      = "example-run-token-issuer"
      bucket_regional_domain_name = "example-run-token-issuer.s3.us-east-2.amazonaws.com"
      id                          = "example-run-token-issuer"
    }
  }

  override_resource {
    target = aws_cloudfront_distribution.run_token_issuer
    values = {
      arn         = "arn:aws:cloudfront::aws:distribution/example-run-token-issuer"
      domain_name = "issuer.example.invalid"
      id          = "example-run-token-issuer"
    }
  }

  override_resource {
    target = aws_cloudfront_origin_access_control.run_token_issuer
    values = {
      id = "example-origin-access-control"
    }
  }

  override_resource {
    target = aws_lambda_function.admission
    values = {
      arn = "arn:aws:lambda:us-east-2:aws:function:example-admission"
      id  = "example-admission"
    }
  }

  override_resource {
    target = aws_lambda_function.cancel
    values = {
      arn = "arn:aws:lambda:us-east-2:aws:function:example-cancel"
      id  = "example-cancel"
    }
  }

  override_resource {
    target = aws_lambda_function_url.cancel
    values = {
      function_url = "https://cancel.example.invalid/"
    }
  }

  override_resource {
    target = aws_bedrockagentcore_gateway.entry
    values = {
      gateway_arn   = "arn:aws:bedrock-agentcore:us-east-2:aws:gateway/example-entry"
      gateway_id    = "entry-gateway-example"
      protocol_type = null
    }
  }

  override_resource {
    target = aws_bedrockagentcore_gateway_target.entry
    values = {
      target_id = "entry-target-example"
    }
  }

  override_resource {
    target = aws_lambda_function.tool_target
    values = {
      arn                           = "arn:aws:lambda:us-east-2:aws:function:example-tool-function"
      code_sha256                   = "example-code-hash"
      id                            = "example-tool-function"
      invoke_arn                    = "arn:aws:lambda:us-east-2:aws:function:example-tool-function"
      last_modified                 = "2026-11-30T00:00:00Z"
      qualified_arn                 = "arn:aws:lambda:us-east-2:aws:function:example-tool-function:1"
      qualified_invoke_arn          = "arn:aws:lambda:us-east-2:aws:function:example-tool-function:1"
      region                        = "us-east-2"
      response_streaming_invoke_arn = "arn:aws:lambda:us-east-2:aws:function:example-tool-function"
      signing_job_arn               = ""
      signing_profile_version_arn   = ""
      source_code_size              = 0
      tags_all                      = {}
      version                       = "1"
    }
  }

  override_resource {
    target = aws_bedrockagentcore_agent_runtime.agent
    values = {
      agent_runtime_arn         = "arn:aws:bedrock-agentcore:us-east-2:aws:runtime/example"
      agent_runtime_id          = "runtime-example"
      agent_runtime_version     = "1"
      lifecycle_configuration   = []
      platform_version          = "1"
      region                    = "us-east-2"
      tags_all                  = {}
      workload_identity_details = []
    }
  }

  override_resource {
    target = aws_bedrockagentcore_gateway.tools
    values = {
      gateway_arn               = "arn:aws:bedrock-agentcore:us-east-2:aws:gateway/example"
      gateway_id                = "gateway-example"
      gateway_url               = "https://gateway.example.invalid"
      protocol_type             = "MCP"
      region                    = "us-east-2"
      tags_all                  = {}
      workload_identity_details = []
    }
  }

  override_resource {
    target = aws_bedrockagentcore_resource_policy.runtime
    values = {
      region = "us-east-2"
    }
  }

  override_resource {
    target = aws_bedrockagentcore_gateway_target.tools
    values = {
      region    = "us-east-2"
      target_id = "target-example"
    }
  }

}

mock_provider "external" {
  override_during = plan

  override_data {
    target = data.external.governor_package
    values = {
      result = {
        filename     = ".terraform/hypershell/hypershell-agentcore-governor-v0.1.1-arm64.zip"
        base64sha256 = "wVxG5k4q/HNi06qZE3cFgg6Yt+nAyjoW+JY0+8kDx5Y="
      }
    }
  }

  override_data {
    target = data.external.run_token_jwk
    values = {
      result = {
        x = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
        y = "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8"
      }
    }
  }

  override_data {
    target = data.external.connection_key_jwk
    values = {
      result = {
        n = "example-modulus"
        e = "AQAB"
      }
    }
  }
}

variables {
  aws_region = "us-east-2"

  names = {
    gateway                    = "example-gateway"
    gateway_role               = "example-gateway-role"
    gateway_policy             = "example-gateway-policy"
    gateway_target             = "example-tool-target"
    entry_gateway              = "example-entry-gateway"
    entry_gateway_role         = "example-entry-gateway-role"
    entry_gateway_policy       = "example-entry-gateway-policy"
    entry_gateway_target       = "example-entry-target"
    authority_table            = "example-authority"
    grant_table                = "example-grants"
    run_token_issuer_bucket    = "example-run-token-issuer"
    run_token_issuer_oac       = "example-run-token-issuer-oac"
    runtime                    = "example_runtime"
    runtime_role               = "example-runtime-role"
    runtime_policy             = "example-runtime-policy"
    interceptor_function       = "example-interceptor"
    interceptor_alias          = "stable"
    interceptor_role           = "example-interceptor-role"
    interceptor_policy         = "example-interceptor-policy"
    interceptor_updater_role   = "example-interceptor-updater-role"
    interceptor_updater_policy = "example-interceptor-updater-policy"
    interceptor_log_group      = "/aws/lambda/example-interceptor"
    admission_function         = "example-admission"
    admission_alias            = "stable"
    admission_role             = "example-admission-role"
    admission_policy           = "example-admission-policy"
    admission_log_group        = "/aws/lambda/example-admission"
    cancel_function            = "example-cancel"
    cancel_role                = "example-cancel-role"
    cancel_policy              = "example-cancel-policy"
    cancel_log_group           = "/aws/lambda/example-cancel"
    governor_function          = "example-governor"
    governor_role              = "example-governor-role"
    governor_policy            = "example-governor-policy"
    governor_log_group         = "/aws/lambda/example-governor"
    governor_renewal_function  = "example-governor-renewal"
    governor_renewal_role      = "example-governor-renewal-role"
    governor_renewal_policy    = "example-governor-renewal-policy"
    governor_renewal_log_group = "/aws/lambda/example-governor-renewal"
    governor_renewal_schedule  = "example-governor-renewal"
    tool_function              = "example-tool-function"
    tool_role                  = "example-tool-role"
    tool_policy                = "example-tool-policy"
    tool_log_group             = "/aws/lambda/example-tool-function"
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

  private_network = {
    vpc_id                      = "vpc-0123456789abcdef0"
    subnet_ids                  = ["subnet-0123456789abcdef0", "subnet-0123456789abcdef1"]
    runtime_security_group_ids  = ["sg-0123456789abcdef0"]
    endpoint_security_group_ids = ["sg-0123456789abcdef1"]
    route_table_ids             = ["rtb-0123456789abcdef0", "rtb-0123456789abcdef1"]
    provisioning_role_name      = "example-provisioner"
    allowed_dns_domains         = ["updates.example.invalid"]
    entry_ipv4_cidrs            = ["192.0.2.0/24"]
    names = {
      runtime_boundary_policy = "example-runtime-network-boundary"
      dns_allow_domain_list   = "example-allowed-domains"
      dns_block_domain_list   = "example-blocked-domains"
      dns_rule_group          = "example-dns-firewall"
      dns_allow_rule          = "example-dns-allow"
      dns_block_rule          = "example-dns-block"
      dns_association         = "example-dns-association"
      entry_ip_set            = "example-entry-addresses"
      entry_web_acl           = "example-entry-web-acl"
      entry_web_acl_metric    = "example-entry-web-acl"
      entry_allow_rule        = "example-entry-address-allow"
      entry_allow_rule_metric = "example-entry-address-allow"
    }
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
    runtime_audience      = "runtime-audience"
    tool_gateway_audience = "tool-gateway-audience"
  }

  run_token_lifetime = {
    valid_for_seconds = 300
    longest_call      = 120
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

  runtime_environment = {
    HYPERSHELL_ALLOWED_TOOL = "example-target___allowed"
    HYPERSHELL_REFUSED_TOOL = "example-target___refused"
  }
}

run "plans_smallest_agentcore_path" {
  command = plan

  assert {
    condition     = length(aws_secretsmanager_secret_policy.governor_credential_enrollment) == 0
    error_message = "Same-account installs must not manage a credential secret resource policy."
  }

  assert {
    condition     = contains(aws_lambda_function.interceptor[0].architectures, "arm64")
    error_message = "The request interceptor must use arm64."
  }

  assert {
    condition     = contains(aws_lambda_function.governor.architectures, "arm64")
    error_message = "The Governor must use arm64."
  }

  assert {
    condition     = aws_lambda_function.interceptor[0].runtime == var.interceptor_artifact.runtime && aws_lambda_function.interceptor[0].handler == var.interceptor_artifact.handler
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
    condition     = aws_lambda_function.interceptor[0].code_signing_config_arn == var.interceptor_artifact.code_signing_config_arn
    error_message = "The interceptor must enforce Lambda code signing."
  }

  assert {
    condition     = aws_bedrockagentcore_gateway.tools[0].protocol_type == "MCP"
    error_message = "The tool Gateway must use MCP."
  }

  assert {
    condition     = aws_bedrockagentcore_gateway.tools[0].authorizer_type == "CUSTOM_JWT"
    error_message = "The tool Gateway must authenticate the run token with its JWT authorizer."
  }

  assert {
    condition     = aws_bedrockagentcore_gateway.tools[0].authorizer_configuration[0].custom_jwt_authorizer[0].discovery_url == local.run_token_discovery_url && toset(aws_bedrockagentcore_gateway.tools[0].authorizer_configuration[0].custom_jwt_authorizer[0].allowed_audience) == toset([var.run_token_authorizer.tool_gateway_audience])
    error_message = "The Gateway JWT authorizer must use the configured discovery URL and audiences."
  }

  assert {
    condition     = length(aws_bedrockagentcore_gateway.tools[0].interceptor_configuration) == 1 && length(aws_bedrockagentcore_gateway.tools[0].interceptor_configuration[0].interception_points) == 1 && contains(aws_bedrockagentcore_gateway.tools[0].interceptor_configuration[0].interception_points, "REQUEST")
    error_message = "The Gateway must have exactly one REQUEST interception point."
  }

  assert {
    condition     = aws_bedrockagentcore_gateway.tools[0].interceptor_configuration[0].input_configuration[0].pass_request_headers
    error_message = "The Gateway must pass the verified run-token header to the REQUEST interceptor."
  }

  assert {
    condition = toset(aws_bedrockagentcore_agent_runtime.agent[0].request_header_configuration[0].request_header_allowlist) == toset([
      "X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token",
    ])
    error_message = "The Runtime must accept only the run-token handoff header."
  }

  assert {
    condition = (
      length(aws_bedrockagentcore_agent_runtime.agent[0].environment_variables) == 3 &&
      aws_bedrockagentcore_agent_runtime.agent[0].environment_variables["HYPERSHELL_ALLOWED_TOOL"] == var.runtime_environment["HYPERSHELL_ALLOWED_TOOL"] &&
      aws_bedrockagentcore_agent_runtime.agent[0].environment_variables["HYPERSHELL_REFUSED_TOOL"] == var.runtime_environment["HYPERSHELL_REFUSED_TOOL"] &&
      aws_bedrockagentcore_agent_runtime.agent[0].environment_variables["HYPERSHELL_GATEWAY_URL"] == aws_bedrockagentcore_gateway.tools[0].gateway_url
    )
    error_message = "The Runtime must receive this apply's Gateway URL together with its configured environment."
  }

  assert {
    condition     = length(aws_bedrockagentcore_gateway.tools[0].policy_engine_configuration) == 0
    error_message = "Policy engine attachment must be off by default."
  }

  assert {
    condition     = length(aws_bedrockagentcore_gateway_target.tools[0].target_configuration[0].mcp[0].lambda[0].tool_schema[0].inline_payload) == length(var.tools)
    error_message = "The target must expose every variable-defined tool."
  }

  assert {
    condition = alltrue([
      for tool in aws_bedrockagentcore_gateway_target.tools[0].target_configuration[0].mcp[0].lambda[0].tool_schema[0].inline_payload :
      length(tool.input_schema[0].property) == 1
    ])
    error_message = "Each tool input schema must come from variables."
  }
}

run "allows_one_hosted_enrollment_role_to_write_the_credential_secret" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "arn:aws:secretsmanager:us-east-2:111122223333:secret:example-governor"
      kms_key_arn                = "arn:aws:kms:us-east-2:111122223333:key/example-governor"
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:role/example/team!blue/hosted-enrollment"
    }
  }

  assert {
    condition = (
      length(aws_secretsmanager_secret_policy.governor_credential_enrollment) == 1 &&
      one(aws_secretsmanager_secret_policy.governor_credential_enrollment).secret_arn == var.governor_credential_secret.secret_arn
    )
    error_message = "Hosted enrollment must manage only the configured Governor credential secret policy."
  }

  assert {
    condition = jsondecode(one(aws_secretsmanager_secret_policy.governor_credential_enrollment).policy).Statement == [{
      Effect = "Allow"
      Principal = {
        AWS = var.governor_credential_secret.hosted_enrollment_role_arn
      }
      Action   = ["secretsmanager:PutSecretValue"]
      Resource = [var.governor_credential_secret.secret_arn]
    }]
    error_message = "The credential secret policy must allow only the configured hosted role to put its value."
  }

  assert {
    condition = alltrue([
      for statement in jsondecode(one(aws_secretsmanager_secret_policy.governor_credential_enrollment).policy).Statement :
      statement.Principal.AWS != "*" &&
      statement.Resource != ["*"] &&
      toset(statement.Action) == toset(["secretsmanager:PutSecretValue"])
    ])
    error_message = "Hosted enrollment must never grant a wildcard principal, wildcard resource, or another secret action."
  }
}

run "allows_the_maximum_iam_role_path_length" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "arn:aws:secretsmanager:us-east-2:111122223333:secret:example-governor"
      kms_key_arn                = "arn:aws:kms:us-east-2:111122223333:key/example-governor"
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:role/${join("", [for index in range(510) : "a"])}/r"
    }
  }
}

run "refuses_hosted_enrollment_without_a_customer_key" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "arn:aws:secretsmanager:us-east-2:111122223333:secret:example-governor"
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:role/example-hosted-enrollment"
    }
  }

  expect_failures = [var.governor_credential_secret]
}

# The region-only hosted path: no ARN, the secret is found by its fixed name, and the cross-account write
# permission names that exact looked-up ARN.
run "allows_hosted_enrollment_with_the_secret_found_by_name" {
  command = plan

  override_data {
    target = data.aws_secretsmanager_secret.governor_credential
    values = {
      arn        = "arn:aws:secretsmanager:us-east-2:aws:secret:hypershell/governor-credential-AbCdEf"
      kms_key_id = "alias/hypershell-governor-credential"
    }
  }

  override_data {
    target = data.aws_kms_key.governor_credential
    values = {
      arn = "arn:aws:kms:us-east-2:111122223333:key/example-governor"
    }
  }

  variables {
    governor_credential_secret = {
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:role/example-hosted-enrollment"
    }
  }

  assert {
    condition = (
      data.aws_secretsmanager_secret.governor_credential[0].name == "hypershell/governor-credential" &&
      aws_secretsmanager_secret_policy.governor_credential_enrollment[0].secret_arn == data.aws_secretsmanager_secret.governor_credential[0].arn &&
      jsondecode(aws_secretsmanager_secret_policy.governor_credential_enrollment[0].policy).Statement[0].Resource == [data.aws_secretsmanager_secret.governor_credential[0].arn] &&
      jsondecode(aws_secretsmanager_secret_policy.governor_credential_enrollment[0].policy).Statement[0].Principal.AWS == var.governor_credential_secret.hosted_enrollment_role_arn
    )
    error_message = "Hosted enrollment without an ARN must grant the hosted role write access to exactly the secret found by name."
  }

  assert {
    condition = (
      data.aws_kms_key.governor_credential[0].key_id == "alias/hypershell-governor-credential" &&
      alltrue([for role in ["governor", "governor_renewal"] : anytrue([
        for statement in jsondecode(aws_iam_role_policy.execution[role].policy).Statement :
        contains(statement.Action, "kms:Decrypt") && statement.Resource == ["arn:aws:kms:us-east-2:111122223333:key/example-governor"]
      ])])
    )
    error_message = "Both Governor roles must get the KMS key of the secret found by name, resolved to its ARN."
  }
}

# The AWS-managed Secrets Manager key can't be used from another account, so hosted enrollment refuses it.
run "refuses_hosted_enrollment_when_the_secret_found_by_name_has_no_customer_key" {
  command = plan

  variables {
    governor_credential_secret = {
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:role/example-hosted-enrollment"
    }
  }

  expect_failures = [aws_secretsmanager_secret_policy.governor_credential_enrollment]
}

run "refuses_a_wildcard_credential_secret_arn_for_hosted_enrollment" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "arn:aws:secretsmanager:us-east-2:111122223333:secret:*"
      kms_key_arn                = "arn:aws:kms:us-east-2:111122223333:key/example-governor"
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:role/example-hosted-enrollment"
    }
  }

  expect_failures = [var.governor_credential_secret]
}

run "refuses_a_wildcard_hosted_enrollment_principal" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "arn:aws:secretsmanager:us-east-2:111122223333:secret:example-governor"
      kms_key_arn                = "arn:aws:kms:us-east-2:111122223333:key/example-governor"
      hosted_enrollment_role_arn = "*"
    }
  }

  expect_failures = [var.governor_credential_secret]
}

run "refuses_a_non_role_hosted_enrollment_principal" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "arn:aws:secretsmanager:us-east-2:111122223333:secret:example-governor"
      kms_key_arn                = "arn:aws:kms:us-east-2:111122223333:key/example-governor"
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:root"
    }
  }

  expect_failures = [var.governor_credential_secret]
}

run "refuses_an_iam_user_as_the_hosted_enrollment_principal" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "arn:aws:secretsmanager:us-east-2:111122223333:secret:example-governor"
      kms_key_arn                = "arn:aws:kms:us-east-2:111122223333:key/example-governor"
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:user/example-enrollment"
    }
  }

  expect_failures = [var.governor_credential_secret]
}

run "refuses_an_assumed_role_as_the_hosted_enrollment_principal" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "arn:aws:secretsmanager:us-east-2:111122223333:secret:example-governor"
      kms_key_arn                = "arn:aws:kms:us-east-2:111122223333:key/example-governor"
      hosted_enrollment_role_arn = "arn:aws:sts::210987654321:assumed-role/example-enrollment/example-session"
    }
  }

  expect_failures = [var.governor_credential_secret]
}

run "refuses_a_wildcard_in_the_hosted_enrollment_role_arn" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "arn:aws:secretsmanager:us-east-2:111122223333:secret:example-governor"
      kms_key_arn                = "arn:aws:kms:us-east-2:111122223333:key/example-governor"
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:role/example-*"
    }
  }

  expect_failures = [var.governor_credential_secret]
}

run "refuses_an_invalid_hosted_enrollment_role_name" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "arn:aws:secretsmanager:us-east-2:111122223333:secret:example-governor"
      kms_key_arn                = "arn:aws:kms:us-east-2:111122223333:key/example-governor"
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:role/not a role"
    }
  }

  expect_failures = [var.governor_credential_secret]
}

run "refuses_an_overlong_hosted_enrollment_role_path" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "arn:aws:secretsmanager:us-east-2:111122223333:secret:example-governor"
      kms_key_arn                = "arn:aws:kms:us-east-2:111122223333:key/example-governor"
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:role/${join("", [for index in range(511) : "a"])}/r"
    }
  }

  expect_failures = [var.governor_credential_secret]
}

run "refuses_a_space_in_the_hosted_enrollment_role_path" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "arn:aws:secretsmanager:us-east-2:111122223333:secret:example-governor"
      kms_key_arn                = "arn:aws:kms:us-east-2:111122223333:key/example-governor"
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:role/team blue/hosted-enrollment"
    }
  }

  expect_failures = [var.governor_credential_secret]
}

run "refuses_a_question_mark_in_the_hosted_enrollment_role_path" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "arn:aws:secretsmanager:us-east-2:111122223333:secret:example-governor"
      kms_key_arn                = "arn:aws:kms:us-east-2:111122223333:key/example-governor"
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:role/team?blue/hosted-enrollment"
    }
  }

  expect_failures = [var.governor_credential_secret]
}

run "refuses_an_overlong_hosted_enrollment_role_name" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "arn:aws:secretsmanager:us-east-2:111122223333:secret:example-governor"
      kms_key_arn                = "arn:aws:kms:us-east-2:111122223333:key/example-governor"
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:role/${join("", [for index in range(65) : "a"])}"
    }
  }

  expect_failures = [var.governor_credential_secret]
}

run "refuses_a_bare_wildcard_hosted_enrollment_secret" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "*"
      kms_key_arn                = "arn:aws:kms:us-east-2:111122223333:key/example-governor"
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:role/example-hosted-enrollment"
    }
  }

  expect_failures = [var.governor_credential_secret]
}

run "refuses_an_arn_wildcard_hosted_enrollment_secret" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "arn:aws:secretsmanager:us-east-2:111122223333:secret:*"
      kms_key_arn                = "arn:aws:kms:us-east-2:111122223333:key/example-governor"
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:role/example-hosted-enrollment"
    }
  }

  expect_failures = [var.governor_credential_secret]
}

run "refuses_a_question_wildcard_hosted_enrollment_secret" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "arn:aws:secretsmanager:us-east-2:111122223333:secret:example-?"
      kms_key_arn                = "arn:aws:kms:us-east-2:111122223333:key/example-governor"
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:role/example-hosted-enrollment"
    }
  }

  expect_failures = [var.governor_credential_secret]
}

run "refuses_a_wildcard_hosted_enrollment_key" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "arn:aws:secretsmanager:us-east-2:111122223333:secret:example-governor"
      kms_key_arn                = "*"
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:role/example-hosted-enrollment"
    }
  }

  expect_failures = [var.governor_credential_secret]
}

run "refuses_leading_whitespace_on_the_hosted_enrollment_role_arn" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "arn:aws:secretsmanager:us-east-2:111122223333:secret:example-governor"
      kms_key_arn                = "arn:aws:kms:us-east-2:111122223333:key/example-governor"
      hosted_enrollment_role_arn = " arn:aws:iam::210987654321:role/example-hosted-enrollment"
    }
  }

  expect_failures = [var.governor_credential_secret]
}

run "refuses_trailing_whitespace_on_the_hosted_enrollment_role_arn" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "arn:aws:secretsmanager:us-east-2:111122223333:secret:example-governor"
      kms_key_arn                = "arn:aws:kms:us-east-2:111122223333:key/example-governor"
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:role/example-hosted-enrollment "
    }
  }

  expect_failures = [var.governor_credential_secret]
}

run "refuses_leading_whitespace_on_the_hosted_enrollment_secret_arn" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = " arn:aws:secretsmanager:us-east-2:111122223333:secret:example-governor"
      kms_key_arn                = "arn:aws:kms:us-east-2:111122223333:key/example-governor"
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:role/example-hosted-enrollment"
    }
  }

  expect_failures = [var.governor_credential_secret]
}

run "refuses_trailing_whitespace_on_the_hosted_enrollment_secret_arn" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "arn:aws:secretsmanager:us-east-2:111122223333:secret:example-governor "
      kms_key_arn                = "arn:aws:kms:us-east-2:111122223333:key/example-governor"
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:role/example-hosted-enrollment"
    }
  }

  expect_failures = [var.governor_credential_secret]
}

run "refuses_leading_whitespace_on_the_hosted_enrollment_key_arn" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "arn:aws:secretsmanager:us-east-2:111122223333:secret:example-governor"
      kms_key_arn                = " arn:aws:kms:us-east-2:111122223333:key/example-governor"
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:role/example-hosted-enrollment"
    }
  }

  expect_failures = [var.governor_credential_secret]
}

run "refuses_trailing_whitespace_on_the_hosted_enrollment_key_arn" {
  command = plan

  variables {
    governor_credential_secret = {
      secret_arn                 = "arn:aws:secretsmanager:us-east-2:111122223333:secret:example-governor"
      kms_key_arn                = "arn:aws:kms:us-east-2:111122223333:key/example-governor "
      hosted_enrollment_role_arn = "arn:aws:iam::210987654321:role/example-hosted-enrollment"
    }
  }

  expect_failures = [var.governor_credential_secret]
}

run "plans_signed_interceptor_alias_boundary" {
  command = plan

  assert {
    condition = (
      aws_lambda_function.interceptor[0].publish &&
      aws_lambda_function.interceptor[0].code_signing_config_arn == var.interceptor_artifact.code_signing_config_arn &&
      try(length(aws_lambda_function.interceptor[0].layers), 0) == 0 &&
      aws_lambda_alias.interceptor[0].function_name == aws_lambda_function.interceptor[0].function_name &&
      aws_lambda_alias.interceptor[0].function_version == aws_lambda_function.interceptor[0].version &&
      aws_lambda_alias.interceptor[0].function_version != "$LATEST"
    )
    error_message = "The stable interceptor alias must select a published code-signed function version without unsigned layers."
  }

  assert {
    condition = (
      aws_lambda_function.admission[0].publish &&
      aws_lambda_function.admission[0].code_signing_config_arn == var.interceptor_artifact.code_signing_config_arn &&
      try(length(aws_lambda_function.admission[0].layers), 0) == 0 &&
      aws_lambda_alias.admission[0].function_name == aws_lambda_function.admission[0].function_name &&
      aws_lambda_alias.admission[0].function_version == aws_lambda_function.admission[0].version &&
      aws_lambda_alias.admission[0].function_version != "$LATEST"
    )
    error_message = "The stable admission alias must select a published code-signed function version without unsigned layers."
  }

  assert {
    condition = (
      aws_bedrockagentcore_gateway.tools[0].interceptor_configuration[0].interceptor[0].lambda[0].arn == aws_lambda_alias.interceptor[0].arn &&
      aws_bedrockagentcore_gateway.tools[0].interceptor_configuration[0].interceptor[0].lambda[0].arn != aws_lambda_function.interceptor[0].arn
    )
    error_message = "The Gateway must refuse an unqualified interceptor and use only the stable alias ARN."
  }


  assert {
    condition = (
      aws_bedrockagentcore_gateway.entry[0].interceptor_configuration[0].interceptor[0].lambda[0].arn == aws_lambda_alias.admission[0].arn &&
      aws_bedrockagentcore_gateway.entry[0].interceptor_configuration[0].interceptor[0].lambda[0].arn != aws_lambda_function.admission[0].arn
    )
    error_message = "The entry Gateway must refuse an unqualified admission interceptor and use only its stable alias ARN."
  }

  assert {
    condition = toset(flatten([
      for statement in jsondecode(aws_iam_role_policy.execution["entry_gateway"].policy).Statement : [
        for action in statement.Action : [for resource in statement.Resource : "${action}|${resource}"]
        if action == "lambda:InvokeFunction"
      ]
      ])) == toset([
      "lambda:InvokeFunction|${aws_lambda_alias.admission[0].arn}",
    ])
    error_message = "The entry Gateway role may invoke the admission alias, never the unqualified function."
  }

  assert {
    condition = toset(flatten([
      for statement in jsondecode(aws_iam_role_policy.execution["gateway"].policy).Statement : [
        for action in statement.Action : [for resource in statement.Resource : "${action}|${resource}"]
        if action == "lambda:InvokeFunction"
      ]
      ])) == toset([
      "lambda:InvokeFunction|${aws_lambda_alias.interceptor[0].arn}",
      "lambda:InvokeFunction|${aws_lambda_function.tool_target[0].arn}",
    ])
    error_message = "The Gateway role may invoke the interceptor alias, never the unqualified function."
  }

  assert {
    condition = toset(flatten([
      for statement in jsondecode(aws_iam_role_policy.interceptor_updater[0].policy).Statement : [
        for action in statement.Action : [for resource in statement.Resource : "${statement.Effect}|${action}|${resource}"]
      ]
      ])) == toset([
      "Allow|lambda:UpdateAlias|${aws_lambda_function.interceptor[0].arn}",
      "Allow|lambda:UpdateAlias|${aws_lambda_function.admission[0].arn}",
      "Deny|lambda:CreateAlias|${aws_lambda_function.interceptor[0].arn}",
      "Deny|lambda:CreateAlias|${aws_lambda_function.admission[0].arn}",
    ])
    error_message = "The updater must authorize alias updates on the two parent functions and remain explicitly denied alias creation."
  }

  assert {
    condition = (
      length(aws_iam_role.interceptor_updater) == 1 &&
      aws_iam_role_policy.interceptor_updater[0].role == aws_iam_role.interceptor_updater[0].id &&
      jsondecode(aws_iam_role.interceptor_updater[0].assume_role_policy).Statement == [{
        Effect    = "Allow"
        Action    = ["sts:AssumeRole"]
        Principal = { AWS = data.aws_iam_session_context.current.issuer_arn }
      }]
    )
    error_message = "The alias updater policy must attach to its created role, which only the deployment identity may assume."
  }
}

run "plans_alias_rollback_without_gateway_reconfiguration" {
  command = plan

  variables {
    admission_alias_version   = "1"
    interceptor_alias_version = "1"
  }

  assert {
    condition = (
      aws_lambda_alias.interceptor[0].function_version == "1" &&
      aws_lambda_alias.admission[0].function_version == "1" &&
      aws_bedrockagentcore_gateway.tools[0].interceptor_configuration[0].interceptor[0].lambda[0].arn == aws_lambda_alias.interceptor[0].arn &&
      aws_bedrockagentcore_gateway.tools[0].protocol_type == "MCP" &&
      aws_bedrockagentcore_gateway.tools[0].authorizer_type == "CUSTOM_JWT" &&
      aws_bedrockagentcore_gateway.tools[0].role_arn == aws_iam_role.execution["gateway"].arn &&
      aws_bedrockagentcore_gateway.tools[0].interceptor_configuration[0].input_configuration[0].pass_request_headers &&
      toset(aws_bedrockagentcore_gateway.tools[0].interceptor_configuration[0].interception_points) == toset(["REQUEST"]) &&
      aws_bedrockagentcore_gateway.entry[0].interceptor_configuration[0].interceptor[0].lambda[0].arn == aws_lambda_alias.admission[0].arn &&
      aws_bedrockagentcore_gateway.entry[0].protocol_type == null &&
      aws_bedrockagentcore_gateway.entry[0].authorizer_type == "NONE" &&
      aws_bedrockagentcore_gateway.entry[0].role_arn == aws_iam_role.execution["entry_gateway"].arn &&
      aws_bedrockagentcore_gateway.entry[0].interceptor_configuration[0].input_configuration[0].pass_request_headers &&
      toset(aws_bedrockagentcore_gateway.entry[0].interceptor_configuration[0].interception_points) == toset(["REQUEST", "RESPONSE"]) &&
      length(aws_bedrockagentcore_gateway.entry[0].policy_engine_configuration) == 0
    )
    error_message = "Rolling either alias back must retain both Gateways' complete existing configuration."
  }

  assert {
    condition     = length(regexall("(?m)^  protocol_type\\s*=", file("${path.module}/entry.tf"))) == 0
    error_message = "The HTTP entry Gateway must leave the Gateway protocol type unset."
  }
}

run "plans_only_registration_and_discovery_resources" {
  command = plan

  variables {
    discovery_only = true

    names = {
      governor_function          = "example-governor-registration"
      governor_role              = "example-governor-registration-role"
      governor_policy            = "example-governor-registration-policy"
      governor_log_group         = "/aws/lambda/example-governor-registration"
      governor_renewal_function  = "example-governor-renewal"
      governor_renewal_role      = "example-governor-renewal-role"
      governor_renewal_policy    = "example-governor-renewal-policy"
      governor_renewal_log_group = "/aws/lambda/example-governor-renewal"
      governor_renewal_schedule  = "example-governor-renewal"
    }

    handler_contract = {
      backend_identity = "example-backend-identity"
      api_url          = "https://api.example.invalid"
    }

    interceptor_artifact = null
    tool_artifact        = null
    durable_execution    = null
    runtime              = null
    run_token_authorizer = null
    tools                = []
  }

  assert {
    condition = (
      length(aws_cloudwatch_log_group.interceptor) == 0 &&
      length(aws_cloudwatch_log_group.admission) == 0 &&
      length(aws_cloudwatch_log_group.cancel) == 0 &&
      length(aws_cloudwatch_log_group.tool_target) == 0 &&
      length(aws_dynamodb_table.authority) == 0 &&
      length(aws_dynamodb_table.grants) == 0 &&
      length(aws_lambda_function.interceptor) == 0 &&
      length(aws_lambda_function.admission) == 0 &&
      length(aws_lambda_function.cancel) == 0 &&
      length(aws_lambda_function.tool_target) == 0 &&
      length(aws_lambda_function_url.cancel) == 0 &&
      length(aws_kms_key.run_token) == 0 &&
      length(aws_s3_bucket.run_token_issuer) == 0 &&
      length(aws_cloudfront_distribution.run_token_issuer) == 0 &&
      length(aws_bedrockagentcore_agent_runtime.agent) == 0 &&
      length(aws_bedrockagentcore_resource_policy.runtime) == 0 &&
      length(aws_bedrockagentcore_gateway.entry) == 0 &&
      length(aws_bedrockagentcore_gateway.tools) == 0 &&
      length(aws_bedrockagentcore_gateway_target.entry) == 0 &&
      length(aws_bedrockagentcore_gateway_target.tools) == 0 &&
      length(aws_iam_role_policy.governor_runtime) == 0 &&
      length(aws_iam_role_policy.entry_gateway_runtime) == 0 &&
      length(aws_iam_role_policy.cancel_runtime) == 0
    )
    error_message = "Discovery-only installs must omit every governed Runtime, Gateway, interceptor, authority-table, and tool-target resource."
  }

  assert {
    condition = (
      toset(keys(aws_iam_role.execution)) == toset(["governor", "governor_renewal"]) &&
      toset(keys(aws_iam_role_policy.execution)) == toset(["governor", "governor_renewal"])
    )
    error_message = "Discovery-only installs must create only the registration and renewal execution roles."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_role_policy.execution["governor"].policy).Statement : statement
      if statement.Effect == "Allow" &&
      toset(statement.Action) == toset([
        "secretsmanager:GetSecretValue",
        "secretsmanager:PutSecretValue",
      ]) &&
      statement.Resource == [var.governor_credential_secret.secret_arn]
    ]) != null
    error_message = "The registration role must read and replace only the configured credential secret."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_role_policy.execution["governor"].policy).Statement : statement
      if anytrue([for action in statement.Action : startswith(lower(action), "kms:")])
      ]) == {
      Effect = "Allow"
      Action = [
        "kms:Decrypt",
        "kms:GenerateDataKey",
        "kms:Encrypt",
      ]
      Resource = [var.governor_credential_secret.kms_key_arn]
      Condition = {
        StringEquals = {
          "kms:ViaService" = "secretsmanager.${var.aws_region}.${data.aws_partition.current.dns_suffix}"
        }
      }
    }
    error_message = "Registration must read and encrypt the credential only through Secrets Manager with the configured key."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_role_policy.execution["governor_renewal"].policy).Statement : statement
      if anytrue([for action in statement.Action : startswith(lower(action), "kms:")])
      ]) == {
      Effect   = "Allow"
      Action   = ["kms:Decrypt"]
      Resource = [var.governor_credential_secret.kms_key_arn]
      Condition = {
        StringEquals = {
          "kms:ViaService" = "secretsmanager.${var.aws_region}.${data.aws_partition.current.dns_suffix}"
        }
      }
    }
    error_message = "Renewal must decrypt the credential only through Secrets Manager with the configured key."
  }

  assert {
    condition = alltrue(flatten([
      for policy in values(aws_iam_role_policy.execution) : [
        for statement in jsondecode(policy.policy).Statement :
        !anytrue([for action in statement.Action : startswith(lower(action), "kms:")]) || statement.Resource != ["*"]
      ]
    ]))
    error_message = "Registration and renewal must never receive wildcard KMS resources."
  }

  assert {
    condition = (
      length(aws_lambda_function.governor.durable_config) == 0 &&
      jsonencode(aws_lambda_function.governor.environment[0].variables) == jsonencode({
        HYPERSHELL_API_URL                        = var.handler_contract.api_url
        HYPERSHELL_BACKEND_IDENTITY               = var.handler_contract.backend_identity
        HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN = var.governor_credential_secret.secret_arn
        HYPERSHELL_GOVERNOR_MODE                  = "register"
      })
    )
    error_message = "The discovery-only Governor function must expose only the registration contract and must not use durable execution."
  }

  assert {
    condition = jsonencode(aws_lambda_function.governor_renewal.environment[0].variables) == jsonencode({
      HYPERSHELL_API_URL                        = var.handler_contract.api_url
      HYPERSHELL_DISCOVERY_INTERVAL_MINUTES     = tostring(var.discovery_interval_minutes)
      HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN = var.governor_credential_secret.secret_arn
      HYPERSHELL_GOVERNOR_MODE                  = "renew"
      HYPERSHELL_GOVERNOR_PROFILE               = "discovery"
    })
    error_message = "Discovery-only renewal must not depend on an interceptor created by the full profile."
  }

  assert {
    condition = [
      for role, policy in aws_iam_role_policy.execution : role
      if anytrue([
        for statement in jsondecode(policy.policy).Statement :
        toset(statement.Action) == toset(local.discovery_read_actions)
      ])
    ] == ["governor_renewal"]
    error_message = "Only the renewal role may receive the nine read-only discovery actions."
  }
}

mock_provider "http" {}

run "uses_explicit_authority_keys_without_reading_the_control_plane" {
  command = plan

  assert {
    condition = (
      length(data.http.authority_keys) == 0 &&
      aws_lambda_function.interceptor[0].environment[0].variables["HYPERSHELL_AUTHORITY_KEYS"] == "fixture-authority-keys" &&
      aws_lambda_function.admission[0].environment[0].variables["HYPERSHELL_AUTHORITY_KEYS"] == "fixture-authority-keys" &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_AUTHORITY_KEYS"] == "fixture-authority-keys"
    )
    error_message = "Explicit authority keys must be used as given, without a request to the control plane."
  }
}

run "reads_published_authority_keys_by_default" {
  command = plan

  variables {
    handler_contract = {
      backend_id       = "example-backend"
      backend_identity = "example-backend-identity"
      api_url          = "https://api.example.invalid/"
    }
  }

  override_data {
    target = data.http.authority_keys[0]
    values = {
      status_code   = 200
      response_body = "{\n  \"authority-key-1\": {\"kty\": \"OKP\", \"crv\": \"Ed25519\", \"x\": \"11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo\"},\n  \"authority-key-0\": {\"kty\": \"OKP\", \"crv\": \"Ed25519\", \"x\": \"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8\"}\n}"
    }
  }

  assert {
    condition     = data.http.authority_keys[0].url == "https://api.example.invalid/.well-known/hypershell-authority-keys.json"
    error_message = "The keys must be read from the control plane's published key document."
  }

  assert {
    condition = alltrue([
      for keys in [
        aws_lambda_function.interceptor[0].environment[0].variables["HYPERSHELL_AUTHORITY_KEYS"],
        aws_lambda_function.admission[0].environment[0].variables["HYPERSHELL_AUTHORITY_KEYS"],
        aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_AUTHORITY_KEYS"],
        ] : jsondecode(keys) == {
        "authority-key-0" = { crv = "Ed25519", kty = "OKP", x = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8" }
        "authority-key-1" = { crv = "Ed25519", kty = "OKP", x = "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo" }
      }
    ])
    error_message = "Every authority verifier must receive the current and overlap keys the control plane published."
  }
}

run "does_not_read_authority_keys_for_discovery_only" {
  command = plan

  variables {
    discovery_only = true
    handler_contract = {
      backend_identity = "example-backend-identity"
      api_url          = "https://api.example.invalid"
    }
    interceptor_artifact = null
    tool_artifact        = null
    durable_execution    = null
    runtime              = null
  }

  assert {
    condition     = length(data.http.authority_keys) == 0
    error_message = "A discovery-only install verifies no authority and must not read the keys."
  }
}

run "refuses_to_read_authority_keys_without_https" {
  command = plan

  variables {
    handler_contract = {
      backend_id       = "example-backend"
      backend_identity = "example-backend-identity"
      api_url          = "http://api.example.invalid"
    }
  }

  override_data {
    target = data.http.authority_keys[0]
    values = {
      status_code   = 200
      response_body = "{\"authority-key-1\": {\"kty\": \"OKP\", \"crv\": \"Ed25519\", \"x\": \"11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo\"}}"
    }
  }

  expect_failures = [data.http.authority_keys[0]]
}

run "refuses_to_read_authority_keys_over_another_scheme" {
  command = plan

  variables {
    handler_contract = {
      backend_id       = "example-backend"
      backend_identity = "example-backend-identity"
      api_url          = "file:///authority"
    }
  }

  override_data {
    target = data.http.authority_keys[0]
    values = {
      status_code   = 200
      response_body = "{\"authority-key-1\": {\"kty\": \"OKP\", \"crv\": \"Ed25519\", \"x\": \"11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo\"}}"
    }
  }

  expect_failures = [data.http.authority_keys[0]]
}

run "plans_explicit_authority_keys_with_a_plain_http_url_without_a_request" {
  command = plan

  variables {
    handler_contract = {
      backend_id       = "example-backend"
      backend_identity = "example-backend-identity"
      authority_keys   = "fixture-authority-keys"
      api_url          = "http://api.example.invalid"
    }
  }

  assert {
    condition     = length(data.http.authority_keys) == 0
    error_message = "Explicit authority keys must not cause a request, whatever the URL scheme."
  }
}

run "plans_discovery_only_with_a_plain_http_url_without_a_request" {
  command = plan

  variables {
    discovery_only = true
    handler_contract = {
      backend_identity = "example-backend-identity"
      api_url          = "http://api.example.invalid"
    }
    interceptor_artifact = null
    tool_artifact        = null
    durable_execution    = null
    runtime              = null
  }

  assert {
    condition     = length(data.http.authority_keys) == 0
    error_message = "A discovery-only install must not read the keys, whatever the URL scheme."
  }
}

run "refuses_an_array_of_authority_keys" {
  command = plan

  variables {
    handler_contract = {
      backend_id       = "example-backend"
      backend_identity = "example-backend-identity"
      api_url          = "https://api.example.invalid"
    }
  }

  override_data {
    target = data.http.authority_keys[0]
    values = {
      status_code   = 200
      response_body = "[{\"kty\": \"OKP\", \"crv\": \"Ed25519\", \"x\": \"11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo\"}]"
    }
  }

  expect_failures = [data.http.authority_keys[0]]
}

run "refuses_an_unavailable_authority_key_document" {
  command = plan

  variables {
    handler_contract = {
      backend_id       = "example-backend"
      backend_identity = "example-backend-identity"
      api_url          = "https://api.example.invalid"
    }
  }

  override_data {
    target = data.http.authority_keys[0]
    values = {
      status_code   = 503
      response_body = "{\"authority-key-1\": {\"kty\": \"OKP\", \"crv\": \"Ed25519\", \"x\": \"11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo\"}}"
    }
  }

  expect_failures = [data.http.authority_keys[0]]
}

run "refuses_an_empty_authority_key_document" {
  command = plan

  variables {
    handler_contract = {
      backend_id       = "example-backend"
      backend_identity = "example-backend-identity"
      api_url          = "https://api.example.invalid"
    }
  }

  override_data {
    target = data.http.authority_keys[0]
    values = {
      status_code   = 200
      response_body = "{}"
    }
  }

  expect_failures = [data.http.authority_keys[0]]
}

run "refuses_an_authority_key_document_that_is_not_json" {
  command = plan

  variables {
    handler_contract = {
      backend_id       = "example-backend"
      backend_identity = "example-backend-identity"
      api_url          = "https://api.example.invalid"
    }
  }

  override_data {
    target = data.http.authority_keys[0]
    values = {
      status_code   = 200
      response_body = "<html></html>"
    }
  }

  expect_failures = [data.http.authority_keys[0]]
}

run "refuses_a_run_token_key_set_as_authority_keys" {
  command = plan

  variables {
    handler_contract = {
      backend_id       = "example-backend"
      backend_identity = "example-backend-identity"
      api_url          = "https://api.example.invalid"
    }
  }

  override_data {
    target = data.http.authority_keys[0]
    values = {
      status_code   = 200
      response_body = "{\"keys\": [{\"kty\": \"EC\", \"crv\": \"P-256\", \"kid\": \"run-token-key-1\"}]}"
    }
  }

  expect_failures = [data.http.authority_keys[0]]
}

run "refuses_an_authority_key_of_another_algorithm" {
  command = plan

  variables {
    handler_contract = {
      backend_id       = "example-backend"
      backend_identity = "example-backend-identity"
      api_url          = "https://api.example.invalid"
    }
  }

  override_data {
    target = data.http.authority_keys[0]
    values = {
      status_code   = 200
      response_body = "{\"authority-key-1\": {\"kty\": \"EC\", \"crv\": \"P-256\", \"x\": \"11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo\"}}"
    }
  }

  expect_failures = [data.http.authority_keys[0]]
}

run "refuses_an_authority_key_with_extra_members" {
  command = plan

  variables {
    handler_contract = {
      backend_id       = "example-backend"
      backend_identity = "example-backend-identity"
      api_url          = "https://api.example.invalid"
    }
  }

  override_data {
    target = data.http.authority_keys[0]
    values = {
      status_code   = 200
      response_body = "{\"authority-key-1\": {\"kty\": \"OKP\", \"crv\": \"Ed25519\", \"x\": \"11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo\", \"d\": \"11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo\"}}"
    }
  }

  expect_failures = [data.http.authority_keys[0]]
}

run "refuses_a_malformed_authority_public_key" {
  command = plan

  variables {
    handler_contract = {
      backend_id       = "example-backend"
      backend_identity = "example-backend-identity"
      api_url          = "https://api.example.invalid"
    }
  }

  override_data {
    target = data.http.authority_keys[0]
    values = {
      status_code   = 200
      response_body = "{\"authority-key-1\": {\"kty\": \"OKP\", \"crv\": \"Ed25519\", \"x\": \"c2hvcnQ\"}}"
    }
  }

  expect_failures = [data.http.authority_keys[0]]
}

run "wires_held_authority" {
  command = plan

  assert {
    condition = aws_dynamodb_table.authority[0].hash_key == "run_id" && one([
      for attribute in aws_dynamodb_table.authority[0].attribute : attribute
      if attribute.name == "run_id" && attribute.type == "S"
    ]) != null
    error_message = "Held authority must be keyed by the string run_id."
  }

  assert {
    condition     = aws_dynamodb_table.authority[0].ttl[0].enabled && aws_dynamodb_table.authority[0].ttl[0].attribute_name == "expires_at"
    error_message = "Held authority must expire through the expires_at TTL field."
  }

  assert {
    condition = (
      length(aws_lambda_function.interceptor[0].environment[0].variables) == 7 &&
      aws_lambda_function.interceptor[0].environment[0].variables["HYPERSHELL_INTERCEPTOR_MODE"] == "tool" &&
      aws_lambda_function.interceptor[0].environment[0].variables["HYPERSHELL_AUTHORITY_KEYS"] == var.handler_contract.authority_keys &&
      aws_lambda_function.interceptor[0].environment[0].variables["HYPERSHELL_AUTHORITY_TABLE"] == aws_dynamodb_table.authority[0].name &&
      aws_lambda_function.interceptor[0].environment[0].variables["HYPERSHELL_BACKEND_ID"] == var.handler_contract.backend_id &&
      aws_lambda_function.interceptor[0].environment[0].variables["HYPERSHELL_RUN_TOKEN_AUDIENCE"] == var.run_token_authorizer.tool_gateway_audience &&
      aws_lambda_function.interceptor[0].environment[0].variables["HYPERSHELL_RUN_TOKEN_ISSUER"] == local.run_token_issuer &&
      aws_lambda_function.interceptor[0].environment[0].variables["HYPERSHELL_RUN_TOKEN_KEY_ID"] == aws_kms_key.run_token[0].key_id
    )
    error_message = "The interceptor must receive only its approved authority inputs."
  }

  assert {
    condition = (
      length(aws_lambda_function.governor.environment[0].variables) == 5 &&
      aws_lambda_function.governor.environment[0].variables["HYPERSHELL_API_URL"] == var.handler_contract.api_url &&
      aws_lambda_function.governor.environment[0].variables["HYPERSHELL_AUTHORITY_TABLE"] == aws_dynamodb_table.authority[0].name &&
      aws_lambda_function.governor.environment[0].variables["HYPERSHELL_RUNTIME_ARN"] == aws_bedrockagentcore_agent_runtime.agent[0].agent_runtime_arn &&
      aws_lambda_function.governor.environment[0].variables["HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN"] == var.governor_credential_secret.secret_arn &&
      aws_lambda_function.governor.environment[0].variables["HYPERSHELL_BACKEND_IDENTITY"] == var.handler_contract.backend_identity &&
      !contains(keys(aws_lambda_function.governor.environment[0].variables), "HYPERSHELL_GOVERNOR_CREDENTIAL") &&
      !contains(keys(aws_lambda_function.governor.environment[0].variables), "HYPERSHELL_GOVERNOR_SESSION") &&
      !contains(keys(aws_lambda_function.governor.environment[0].variables), "HYPERSHELL_GOVERNOR_LEASE_GENERATION")
    )
    error_message = "The Governor must receive only the Runtime, API, authority table, and credential-secret coordinates."
  }
}

run "enforces_sensitive_role_permissions" {
  command = plan

  # Native credential storage: AgentCore's token vault is the one store for a connection's client secret. No role
  # may write a secret except the Governor credential's own path, and the only Secrets Manager grants for
  # connections are on AgentCore's managed path (it creates and deletes a provider's secret as the caller; the tool
  # gateway reads it at call time). Nothing grants on a path of ours for connections.
  assert {
    condition = alltrue(flatten([
      for role, policy in aws_iam_role_policy.execution : [
        for statement in jsondecode(policy.policy).Statement : [
          for resource in statement.Resource : statement.Effect != "Allow" || !strcontains(resource, ":secret:${var.name_prefix}/connections/")
        ]
      ]
    ]))
    error_message = "No role may hold a grant on a connection secret of ours: connection secrets live in AgentCore's token vault."
  }

  # Any Allow statement whose action pattern covers CreateSecret or DeleteSecret (IAM matches case-insensitively,
  # with wildcards) belongs only to the connection provisioner, and only on AgentCore's managed provider secrets. A
  # Deny statement grants nothing, so it is never refused.
  assert {
    condition = alltrue(flatten([
      for role, policy in aws_iam_role_policy.execution : [
        for statement in jsondecode(policy.policy).Statement : statement.Effect != "Allow" || !anytrue([
          for pattern in statement.Action : anytrue([
            for action in ["secretsmanager:createsecret", "secretsmanager:deletesecret"] :
            length(regexall("^${replace(replace(lower(pattern), "*", ".*"), "?", ".")}$", action)) > 0
          ])
        ]) || (role == "connection_provisioner" && toset(statement.Resource) == toset([local.connection_managed_secret_arn_pattern]))
      ]
    ]))
    error_message = "Only the connection provisioner may create or delete a secret, and only AgentCore's managed provider secrets."
  }

  # The same rule refuses a wildcard, another case, another role or another resource, accepts the one grant, and
  # never refuses a Deny statement.
  assert {
    condition = [
      for case in [
        { role = "gateway", statement = { Effect = "Allow", Action = ["secretsmanager:Create*"], Resource = ["arn:aws:secretsmanager:us-east-1:000000000000:secret:other"] } },
        { role = "connection_provisioner", statement = { Effect = "Allow", Action = ["secretsmanager:*Secret"], Resource = ["arn:aws:secretsmanager:us-east-1:000000000000:secret:other"] } },
        { role = "connection_provisioner", statement = { Effect = "Allow", Action = ["SecretsManager:createsecret"], Resource = ["*"] } },
        { role = "connection_provisioner", statement = { Effect = "Allow", Action = ["secretsmanager:*"], Resource = [local.connection_managed_secret_arn_pattern, "*"] } },
        { role = "governor", statement = { Effect = "Allow", Action = ["secretsmanager:Delete?ecret"], Resource = [local.connection_managed_secret_arn_pattern] } },
        { role = "connection_provisioner", statement = { Effect = "Allow", Action = ["secretsmanager:CreateSecret", "secretsmanager:DeleteSecret"], Resource = [local.connection_managed_secret_arn_pattern] } },
        { role = "gateway", statement = { Effect = "Allow", Action = ["secretsmanager:GetSecretValue"], Resource = [local.connection_managed_secret_arn_pattern] } },
        { role = "gateway", statement = { Effect = "Deny", Action = ["secretsmanager:*"], Resource = ["*"] } },
        ] : case.statement.Effect != "Allow" || !anytrue([
          for pattern in case.statement.Action : anytrue([
            for action in ["secretsmanager:createsecret", "secretsmanager:deletesecret"] :
            length(regexall("^${replace(replace(lower(pattern), "*", ".*"), "?", ".")}$", action)) > 0
          ])
      ]) || (case.role == "connection_provisioner" && toset(case.statement.Resource) == toset([local.connection_managed_secret_arn_pattern]))
    ] == [false, false, false, false, false, true, true, true]
    error_message = "The create-and-delete rule must refuse wildcard, other-case, other-role and other-resource grants, and never a Deny statement."
  }

  assert {
    condition = (
      toset(keys(aws_iam_role.execution)) == toset(keys(local.execution_role_inventory)) &&
      toset(keys(aws_iam_role_policy.execution)) == toset(keys(local.execution_role_inventory)) &&
      length(aws_iam_role.execution) == length(local.execution_role_inventory) &&
      length(aws_iam_role_policy.execution) == length(local.execution_role_inventory) &&
      alltrue([
        for role, policy in aws_iam_role_policy.execution :
        toset(flatten([
          for statement in jsondecode(policy.policy).Statement : [
            for action_pattern in statement.Action : [
              for sensitive_action in [
                "bedrock-agentcore:InvokeAgentRuntime",
                "bedrock-agentcore:StopRuntimeSession",
                "bedrock-agentcore:UpdateGateway",
                "dynamodb:DeleteItem",
                "dynamodb:GetItem",
                "dynamodb:PutItem",
                "dynamodb:Query",
                "dynamodb:Scan",
                "dynamodb:TransactWriteItems",
                "dynamodb:UpdateItem",
                "kms:Decrypt",
                "kms:Encrypt",
                "kms:GenerateDataKey",
                "kms:GetPublicKey",
                "kms:Sign",
                "lambda:CheckpointDurableExecution",
                "lambda:GetDurableExecutionState",
                "lambda:InvokeFunction",
                "secretsmanager:CreateSecret",
                "secretsmanager:DeleteSecret",
                "secretsmanager:GetSecretValue",
                "secretsmanager:PutSecretValue",
                ] : [
                for resource in statement.Resource : "${statement.Effect}|${sensitive_action}|${resource}"
                if length(regexall("^${replace(replace(lower(action_pattern), "*", ".*"), "?", ".")}$", lower(sensitive_action))) > 0
              ]
            ]
          ]])) == toset({
          gateway = [
            "Allow|lambda:InvokeFunction|${aws_lambda_alias.interceptor[0].arn}",
            "Allow|lambda:InvokeFunction|${aws_lambda_function.tool_target[0].arn}",
            "Allow|secretsmanager:GetSecretValue|${local.connection_managed_secret_arn_pattern}",
          ]
          entry_gateway = [
            "Allow|lambda:InvokeFunction|${aws_lambda_alias.admission[0].arn}",
          ]
          admission = [
            "Allow|dynamodb:GetItem|${aws_dynamodb_table.grants[0].arn}",
            "Allow|dynamodb:GetItem|${aws_dynamodb_table.authority[0].arn}",
            "Allow|dynamodb:PutItem|${aws_dynamodb_table.authority[0].arn}",
            "Allow|dynamodb:Query|${aws_dynamodb_table.grants[0].arn}",
            "Allow|dynamodb:UpdateItem|${aws_dynamodb_table.authority[0].arn}",
            "Allow|kms:Sign|${aws_kms_key.run_token[0].arn}",
          ]
          cancel = [
            "Allow|dynamodb:GetItem|${aws_dynamodb_table.authority[0].arn}",
            "Allow|dynamodb:UpdateItem|${aws_dynamodb_table.authority[0].arn}",
          ]
          governor = concat([
            "Allow|lambda:CheckpointDurableExecution|${local.governor_qualified_arn}",
            "Allow|lambda:GetDurableExecutionState|${local.governor_qualified_arn}",
            "Allow|secretsmanager:GetSecretValue|${var.governor_credential_secret.secret_arn}",
            ], var.governor_credential_secret.kms_key_arn == null ? [] : [
            "Allow|kms:Decrypt|${var.governor_credential_secret.kms_key_arn}",
          ])
          connection_provisioner = [
            "Allow|kms:Decrypt|${aws_kms_key.connection[0].arn}",
            "Allow|secretsmanager:CreateSecret|${local.connection_managed_secret_arn_pattern}",
            "Allow|secretsmanager:DeleteSecret|${local.connection_managed_secret_arn_pattern}",
          ]
          governor_renewal = concat([
            "Allow|lambda:InvokeFunction|${local.connection_provisioner_function_arn}",
            "Allow|dynamodb:DeleteItem|${aws_dynamodb_table.grants[0].arn}",
            "Allow|dynamodb:GetItem|${aws_dynamodb_table.authority[0].arn}",
            "Allow|dynamodb:GetItem|${aws_dynamodb_table.grants[0].arn}",
            "Allow|dynamodb:PutItem|${aws_dynamodb_table.grants[0].arn}",
            "Allow|dynamodb:Query|${aws_dynamodb_table.grants[0].arn}",
            "Allow|dynamodb:Scan|${aws_dynamodb_table.authority[0].arn}",
            "Allow|dynamodb:UpdateItem|${aws_dynamodb_table.authority[0].arn}",
            "Allow|secretsmanager:GetSecretValue|${var.governor_credential_secret.secret_arn}",
            ], var.governor_credential_secret.kms_key_arn == null ? [] : [
            "Allow|kms:Decrypt|${var.governor_credential_secret.kms_key_arn}",
          ])
          interceptor = [
            "Allow|dynamodb:GetItem|${aws_dynamodb_table.authority[0].arn}",
            "Allow|dynamodb:UpdateItem|${aws_dynamodb_table.authority[0].arn}",
            "Allow|kms:GetPublicKey|${aws_kms_key.run_token[0].arn}",
          ]
          runtime     = []
          tool_target = []
        }[role])
      ])
    )
    error_message = "Every module role must have exactly its declared sensitive actions and concrete resources."
  }

  assert {
    condition = alltrue([
      for role in ["governor", "governor_renewal"] : one([
        for statement in jsondecode(aws_iam_role_policy.execution[role].policy).Statement : statement
        if anytrue([for action in statement.Action : startswith(lower(action), "kms:")])
      ]).Condition.StringEquals["kms:ViaService"] == "secretsmanager.${var.aws_region}.${data.aws_partition.current.dns_suffix}" &&
      one([
        for statement in jsondecode(aws_iam_role_policy.execution[role].policy).Statement : statement
        if anytrue([for action in statement.Action : startswith(lower(action), "kms:")])
      ]).Resource == [var.governor_credential_secret.kms_key_arn]
    ])
    error_message = "Governor readers must use only the configured credential key through Secrets Manager."
  }

  assert {
    condition = alltrue(flatten([
      for policy in values(aws_iam_role_policy.execution) : [
        for statement in jsondecode(policy.policy).Statement :
        !anytrue([for action in statement.Action : startswith(lower(action), "kms:")]) || statement.Resource != ["*"]
      ]
    ]))
    error_message = "Execution roles must never receive wildcard KMS resources."
  }

  assert {
    condition = (
      length(aws_iam_role_policy.governor_runtime) == 1 &&
      toset(flatten([
        for statement in jsondecode(aws_iam_role_policy.governor_runtime[0].policy).Statement : [
          for action in statement.Action : [
            for resource in statement.Resource : "${statement.Effect}|${action}|${resource}"
          ]
        ]
        ])) == toset([
        "Allow|bedrock-agentcore:InvokeAgentRuntime*|${aws_bedrockagentcore_agent_runtime.agent[0].agent_runtime_arn}",
        "Allow|bedrock-agentcore:InvokeAgentRuntime*|${aws_bedrockagentcore_agent_runtime.agent[0].agent_runtime_arn}/runtime-endpoint/*",
      ])
    )
    error_message = "The optional Governor Runtime policy must allow only this Runtime and its endpoints."
  }

  assert {
    condition = (
      length(regexall("resource\\s+\"aws_iam_role\"\\s+\"execution\"", join("\n", [for tf_file in fileset(path.module, "*.tf") : file("${path.module}/${tf_file}")]))) == 1 &&
      length(regexall("resource\\s+\"aws_iam_role\"\\s+\"interceptor_updater\"", join("\n", [for tf_file in fileset(path.module, "*.tf") : file("${path.module}/${tf_file}")]))) == 1 &&
      length(regexall("resource\\s+\"aws_iam_role\"\\s+\"", join("\n", [for tf_file in fileset(path.module, "*.tf") : file("${path.module}/${tf_file}")]))) == 2 &&
      length(regexall("resource\\s+\"aws_iam_role_policy\"\\s+\"execution\"", join("\n", [for tf_file in fileset(path.module, "*.tf") : file("${path.module}/${tf_file}")]))) == 1 &&
      length(regexall("resource\\s+\"aws_iam_role_policy\"\\s+\"governor_runtime\"", join("\n", [for tf_file in fileset(path.module, "*.tf") : file("${path.module}/${tf_file}")]))) == 1 &&
      length(regexall("resource\\s+\"aws_iam_role_policy\"\\s+\"entry_gateway_runtime\"", join("\n", [for tf_file in fileset(path.module, "*.tf") : file("${path.module}/${tf_file}")]))) == 1 &&
      length(regexall("resource\\s+\"aws_iam_role_policy\"\\s+\"cancel_runtime\"", join("\n", [for tf_file in fileset(path.module, "*.tf") : file("${path.module}/${tf_file}")]))) == 1 &&
      length(regexall("resource\\s+\"aws_iam_role_policy\"\\s+\"governor_renewal_cancel\"", join("\n", [for tf_file in fileset(path.module, "*.tf") : file("${path.module}/${tf_file}")]))) == 1 &&
      length(regexall("resource\\s+\"aws_iam_role_policy\"\\s+\"governor_renewal_entry_gateway\"", join("\n", [for tf_file in fileset(path.module, "*.tf") : file("${path.module}/${tf_file}")]))) == 1 &&
      length(regexall("resource\\s+\"aws_iam_role_policy\"\\s+\"runtime_network_boundary\"", join("\n", [for tf_file in fileset(path.module, "*.tf") : file("${path.module}/${tf_file}")]))) == 1 &&
      length(regexall("resource\\s+\"aws_iam_role_policy\"\\s+\"interceptor_updater\"", join("\n", [for tf_file in fileset(path.module, "*.tf") : file("${path.module}/${tf_file}")]))) == 1 &&
      length(regexall("resource\\s+\"aws_iam_role_policy\"\\s+\"", join("\n", [for tf_file in fileset(path.module, "*.tf") : file("${path.module}/${tf_file}")]))) == 8
    )
    error_message = "All module roles and inline policies must come from the inventoried base table, the tested alias updater, and one tested Runtime grant."
  }
}

run "denies_direct_runtime_invocation" {
  command = plan

  assert {
    condition     = aws_bedrockagentcore_resource_policy.runtime[0].resource_arn == aws_bedrockagentcore_agent_runtime.agent[0].agent_runtime_arn
    error_message = "The invocation boundary must attach to this Runtime and all of its endpoints."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_bedrockagentcore_resource_policy.runtime[0].policy).Statement : statement
      if statement.Effect == "Deny" &&
      statement.Action == "bedrock-agentcore:InvokeAgentRuntime*" &&
      statement.Principal == "*" &&
      statement.Resource == aws_bedrockagentcore_agent_runtime.agent[0].agent_runtime_arn &&
      statement.Condition.ArnNotEquals["aws:PrincipalArn"] == aws_iam_role.execution["entry_gateway"].arn
    ]) != null
    error_message = "The Runtime must deny every invocation action unless the principal is the entry Gateway role."
  }
}

run "enforces_sensitive_role_permissions_without_kms_key" {
  command = plan

  variables {
    governor_invoke_runtime = false
    governor_credential_secret = {
      secret_arn = "arn:aws:secretsmanager:us-east-2:aws:secret:example-governor"
    }
    runtime = {
      container_uri      = "registry.example.invalid/runtime:fixture"
      ecr_repository_arn = "arn:aws:ecr:us-east-2:aws:repository/runtime"
      model_arns         = []
    }
  }

  assert {
    condition = (
      toset(keys(aws_iam_role.execution)) == toset(keys(local.execution_role_inventory)) &&
      toset(keys(aws_iam_role_policy.execution)) == toset(keys(local.execution_role_inventory)) &&
      length(aws_iam_role.execution) == length(local.execution_role_inventory) &&
      length(aws_iam_role_policy.execution) == length(local.execution_role_inventory) &&
      alltrue([
        for role, policy in aws_iam_role_policy.execution :
        toset(flatten([
          for statement in jsondecode(policy.policy).Statement : [
            for action_pattern in statement.Action : [
              for sensitive_action in [
                "bedrock-agentcore:InvokeAgentRuntime",
                "bedrock-agentcore:StopRuntimeSession",
                "bedrock-agentcore:UpdateGateway",
                "dynamodb:DeleteItem",
                "dynamodb:GetItem",
                "dynamodb:PutItem",
                "dynamodb:Query",
                "dynamodb:Scan",
                "dynamodb:TransactWriteItems",
                "dynamodb:UpdateItem",
                "kms:Decrypt",
                "kms:Encrypt",
                "kms:GenerateDataKey",
                "kms:GetPublicKey",
                "kms:Sign",
                "lambda:CheckpointDurableExecution",
                "lambda:GetDurableExecutionState",
                "lambda:InvokeFunction",
                "secretsmanager:CreateSecret",
                "secretsmanager:DeleteSecret",
                "secretsmanager:GetSecretValue",
                "secretsmanager:PutSecretValue",
                ] : [
                for resource in statement.Resource : "${statement.Effect}|${sensitive_action}|${resource}"
                if length(regexall("^${replace(replace(lower(action_pattern), "*", ".*"), "?", ".")}$", lower(sensitive_action))) > 0
              ]
            ]
          ]
          ])) == toset({
          gateway = [
            "Allow|lambda:InvokeFunction|${aws_lambda_alias.interceptor[0].arn}",
            "Allow|lambda:InvokeFunction|${aws_lambda_function.tool_target[0].arn}",
            "Allow|secretsmanager:GetSecretValue|${local.connection_managed_secret_arn_pattern}",
          ]
          entry_gateway = [
            "Allow|lambda:InvokeFunction|${aws_lambda_alias.admission[0].arn}",
          ]
          admission = [
            "Allow|dynamodb:GetItem|${aws_dynamodb_table.grants[0].arn}",
            "Allow|dynamodb:GetItem|${aws_dynamodb_table.authority[0].arn}",
            "Allow|dynamodb:PutItem|${aws_dynamodb_table.authority[0].arn}",
            "Allow|dynamodb:Query|${aws_dynamodb_table.grants[0].arn}",
            "Allow|dynamodb:UpdateItem|${aws_dynamodb_table.authority[0].arn}",
            "Allow|kms:Sign|${aws_kms_key.run_token[0].arn}",
          ]
          cancel = [
            "Allow|dynamodb:GetItem|${aws_dynamodb_table.authority[0].arn}",
            "Allow|dynamodb:UpdateItem|${aws_dynamodb_table.authority[0].arn}",
          ]
          governor = [
            "Allow|lambda:CheckpointDurableExecution|${local.governor_qualified_arn}",
            "Allow|lambda:GetDurableExecutionState|${local.governor_qualified_arn}",
            "Allow|secretsmanager:GetSecretValue|${var.governor_credential_secret.secret_arn}",
          ]
          connection_provisioner = [
            "Allow|kms:Decrypt|${aws_kms_key.connection[0].arn}",
            "Allow|secretsmanager:CreateSecret|${local.connection_managed_secret_arn_pattern}",
            "Allow|secretsmanager:DeleteSecret|${local.connection_managed_secret_arn_pattern}",
          ]
          governor_renewal = [
            "Allow|lambda:InvokeFunction|${local.connection_provisioner_function_arn}",
            "Allow|dynamodb:DeleteItem|${aws_dynamodb_table.grants[0].arn}",
            "Allow|dynamodb:GetItem|${aws_dynamodb_table.authority[0].arn}",
            "Allow|dynamodb:GetItem|${aws_dynamodb_table.grants[0].arn}",
            "Allow|dynamodb:PutItem|${aws_dynamodb_table.grants[0].arn}",
            "Allow|dynamodb:Query|${aws_dynamodb_table.grants[0].arn}",
            "Allow|dynamodb:Scan|${aws_dynamodb_table.authority[0].arn}",
            "Allow|dynamodb:UpdateItem|${aws_dynamodb_table.authority[0].arn}",
            "Allow|secretsmanager:GetSecretValue|${var.governor_credential_secret.secret_arn}",
          ]
          interceptor = [
            "Allow|dynamodb:GetItem|${aws_dynamodb_table.authority[0].arn}",
            "Allow|dynamodb:UpdateItem|${aws_dynamodb_table.authority[0].arn}",
            "Allow|kms:GetPublicKey|${aws_kms_key.run_token[0].arn}",
          ]
          runtime     = []
          tool_target = []
        }[role])
      ])
    )
    error_message = "The sensitive permission table must stay exact when no customer key or Runtime invocation is configured."
  }

  assert {
    condition = alltrue([
      for role in ["governor", "governor_renewal"] : length([
        for statement in jsondecode(aws_iam_role_policy.execution[role].policy).Statement : statement
        if anytrue([for action in statement.Action : startswith(lower(action), "kms:")])
      ]) == 0
    ])
    error_message = "Governor roles must receive no credential-key KMS permissions when no customer key is configured."
  }

  assert {
    condition     = length(aws_iam_role_policy.governor_runtime) == 0
    error_message = "Runtime invocation permission must be omitted when the Governor does not invoke it."
  }

  assert {
    condition = !contains(
      flatten([for statement in jsondecode(aws_iam_role_policy.execution["runtime"].policy).Statement : statement.Action]),
      "bedrock:InvokeModel"
    )
    error_message = "Model invocation permissions must be omitted when no model ARNs are supplied."
  }
}

run "publishes_a_durable_connection_key_that_no_role_can_use_yet" {
  command = plan

  assert {
    condition = (
      aws_kms_key.connection[0].customer_master_key_spec == "RSA_4096" &&
      aws_kms_key.connection[0].key_usage == "ENCRYPT_DECRYPT" &&
      aws_kms_key.connection[0].multi_region == false &&
      aws_kms_key.connection[0].tags == var.tags
    )
    error_message = "The connection key must be one single-region RSA_4096 encryption key whose private half stays in KMS."
  }

  # The value itself is the key's public half, which Terraform reads from the created key, so under the mock
  # provider it is not known at plan time; what can be pinned here is that renewal is given it at all.
  assert {
    condition     = contains(keys(aws_lambda_function.governor_renewal.environment[0].variables), "HYPERSHELL_CONNECTION_ENCRYPTION_KEYS")
    error_message = "Renewal must be given the connection key to publish."
  }

  assert {
    condition = alltrue([
      for name, function in {
        governor    = aws_lambda_function.governor
        interceptor = aws_lambda_function.interceptor[0]
        admission   = aws_lambda_function.admission[0]
        cancel      = aws_lambda_function.cancel[0]
      } : !contains(keys(function.environment[0].variables), "HYPERSHELL_CONNECTION_ENCRYPTION_KEYS")
    ])
    error_message = "Only renewal, which sends the heartbeat, is told the connection key."
  }

  # Only the provisioner's policy names the connection key, and no statement with a KMS action covers every key.
  assert {
    condition = alltrue(flatten([
      for policy in concat(
        [for role, role_policy in aws_iam_role_policy.execution : role_policy.policy if role != "connection_provisioner"],
        [aws_iam_role_policy.governor_renewal_entry_gateway[0].policy],
        [aws_iam_role_policy.interceptor_updater[0].policy],
        ) : [
        !strcontains(policy, aws_kms_key.connection[0].arn),
        !strcontains(policy, aws_kms_key.connection[0].key_id),
        alltrue([
          for statement in jsondecode(policy).Statement :
          !anytrue([for action in flatten([statement.Action]) : startswith(lower(action), "kms:") || action == "*"]) ||
          !anytrue([for resource in flatten([statement.Resource]) : resource == "*"])
        ]),
      ]
    ]))
    error_message = "No role but the connection provisioner may be granted anything on the connection key, and none a KMS action on every key."
  }
}

run "gives_the_connection_key_to_the_provisioner_alone" {
  command = plan

  # Everything the provisioner may do, exactly: write its own log; unwrap with the one key and the one
  # algorithm; and what a recipe makes or removes: a credential provider under the install's own name and tag,
  # which keeps its client secret itself (AgentCore creates and deletes that managed secret as the caller), and a
  # target on the install's one tool gateway. No secret of ours.
  assert {
    condition = (
      jsondecode(aws_iam_role_policy.execution["connection_provisioner"].policy).Statement == [
        {
          Effect   = "Allow"
          Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
          Resource = ["${aws_cloudwatch_log_group.connection_provisioner[0].arn}:*"]
        },
        {
          Effect    = "Allow"
          Action    = ["kms:Decrypt"]
          Resource  = [aws_kms_key.connection[0].arn]
          Condition = { StringEquals = { "kms:EncryptionAlgorithm" = "RSAES_OAEP_SHA_256" } }
        },
        {
          Effect   = "Allow"
          Action   = ["secretsmanager:CreateSecret", "secretsmanager:DeleteSecret"]
          Resource = ["arn:aws:secretsmanager:${var.aws_region}:${data.aws_caller_identity.current.account_id}:secret:bedrock-agentcore-identity!default/oauth2/${var.name_prefix}-connection-*"]
        },
        {
          Effect = "Allow"
          Action = ["bedrock-agentcore:CreateOauth2CredentialProvider", "bedrock-agentcore:TagResource"]
          Resource = [
            "arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:token-vault/default/oauth2credentialprovider/${var.name_prefix}-connection-*",
            "arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:token-vault/default",
          ]
          Condition = { StringEquals = { "aws:RequestTag/hypershell-install" = var.name_prefix } }
        },
        {
          Effect   = "Allow"
          Action   = ["bedrock-agentcore:CreateTokenVault"]
          Resource = ["arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:token-vault/default"]
        },
        {
          Effect   = "Allow"
          Action   = ["bedrock-agentcore:GetOauth2CredentialProvider", "bedrock-agentcore:ListTagsForResource"]
          Resource = ["arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:token-vault/default/oauth2credentialprovider/${var.name_prefix}-connection-*"]
        },
        {
          Effect   = "Allow"
          Action   = ["bedrock-agentcore:GetOauth2CredentialProvider"]
          Resource = ["arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:token-vault/default"]
        },
        {
          Effect = "Allow"
          Action = ["bedrock-agentcore:DeleteOauth2CredentialProvider"]
          Resource = [
            "arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:token-vault/default/oauth2credentialprovider/${var.name_prefix}-connection-*",
            "arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:token-vault/default",
          ]
        },
        {
          Effect   = "Allow"
          Action   = ["bedrock-agentcore:GetTokenVault"]
          Resource = ["arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:token-vault/default"]
        },
        {
          Effect   = "Allow"
          Action   = ["bedrock-agentcore:CreateGatewayTarget", "bedrock-agentcore:DeleteGatewayTarget"]
          Resource = ["arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:gateway/${var.names.gateway}-*"]
        },
        {
          Effect   = "Allow"
          Action   = ["bedrock-agentcore:ListGatewayTargets"]
          Resource = ["*"]
        },
      ]
    )
    error_message = "The connection provisioner's role must allow exactly its own log, decryption with the connection key, and what a recipe makes under the install's own names."
  }

  # The policy's actions are the recipe's exact direct and service-dependent calls on its own resources, with
  # no wildcard action.
  assert {
    condition = (
      toset(flatten([
        for statement in slice(jsondecode(aws_iam_role_policy.execution["connection_provisioner"].policy).Statement, 2, 11) : statement.Action
      ])) == toset(jsondecode(file("${path.module}/connection-provisioning-actions.json")).recipe) &&
      jsondecode(file("${path.module}/connection-provisioning-actions.json")).provisioner == ["kms:Decrypt"] &&
      jsondecode(file("${path.module}/connection-provisioning-actions.json")).renewal == ["lambda:InvokeFunction"] &&
      !anytrue([
        for action in flatten([for statement in jsondecode(aws_iam_role_policy.execution["connection_provisioner"].policy).Statement : statement.Action]) :
        endswith(action, ":*") || action == "*"
      ])
    )
    error_message = "The provisioner's permissions must be the recipe's exact action list with no wildcard action."
  }

  # The provisioner reads no secret: the client secret goes to AgentCore inline and stays there.
  assert {
    condition     = !strcontains(aws_iam_role_policy.execution["connection_provisioner"].policy, "secretsmanager:GetSecretValue")
    error_message = "The connection provisioner must not read any secret: a connection's client secret lives in AgentCore's token vault."
  }

  # The provisioner is the Governor package in another mode. It is given the keys, the recipes the install is
  # set up for, and where their resources go; nothing that reaches the control plane.
  assert {
    condition = (
      toset(keys(aws_lambda_function.connection_provisioner[0].environment[0].variables)) == toset([
        "HYPERSHELL_CONNECTION_ENCRYPTION_KEYS",
        "HYPERSHELL_CONNECTION_GATEWAY_ID",
        "HYPERSHELL_CONNECTION_NAME_PREFIX",
        "HYPERSHELL_CONNECTION_RECIPES",
        "HYPERSHELL_GOVERNOR_MODE",
      ]) &&
      aws_lambda_function.connection_provisioner[0].environment[0].variables["HYPERSHELL_GOVERNOR_MODE"] == "provision" &&
      aws_lambda_function.connection_provisioner[0].environment[0].variables["HYPERSHELL_CONNECTION_RECIPES"] == local.connection_recipes &&
      aws_lambda_function.connection_provisioner[0].environment[0].variables["HYPERSHELL_CONNECTION_NAME_PREFIX"] == var.name_prefix &&
      aws_lambda_function.connection_provisioner[0].role == aws_iam_role.execution["connection_provisioner"].arn &&
      aws_lambda_function.connection_provisioner[0].filename == var.governor_artifact.filename &&
      aws_lambda_function.connection_provisioner[0].handler == var.governor_artifact.handler &&
      aws_lambda_function.connection_provisioner[0].function_name == "${var.name_prefix}-connection-provisioner" &&
      aws_iam_role.execution["connection_provisioner"].name == "${var.name_prefix}-connection-provisioner" &&
      aws_cloudwatch_log_group.connection_provisioner[0].name == "/aws/lambda/${var.name_prefix}-connection-provisioner" &&
      !strcontains(aws_iam_role_policy.execution["connection_provisioner"].policy, "dynamodb")
    )
    error_message = "The connection provisioner must run under its own role with the keys, its recipes and where their resources go: no control-plane address, credential or table."
  }

  # The tool gateway's role may get a connection's token: its own workload token, the provider's token, and
  # the provider's client secret where AgentCore keeps it (managed), each under the install's own names.
  assert {
    condition = (
      slice(jsondecode(aws_iam_role_policy.execution["gateway"].policy).Statement, 1, 4) == [
        {
          Effect = "Allow"
          Action = ["bedrock-agentcore:GetWorkloadAccessToken"]
          Resource = [
            "arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:workload-identity-directory/default",
            "arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:workload-identity-directory/default/workload-identity/${var.names.gateway}-*",
          ]
        },
        {
          Effect = "Allow"
          Action = ["bedrock-agentcore:GetResourceOauth2Token"]
          Resource = [
            "arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:token-vault/default",
            "arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:token-vault/default/oauth2credentialprovider/${var.name_prefix}-connection-*",
            "arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:workload-identity-directory/default",
            "arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:workload-identity-directory/default/workload-identity/${var.names.gateway}-*",
          ]
        },
        {
          Effect   = "Allow"
          Action   = ["secretsmanager:GetSecretValue"]
          Resource = ["arn:aws:secretsmanager:${var.aws_region}:${data.aws_caller_identity.current.account_id}:secret:bedrock-agentcore-identity!default/oauth2/${var.name_prefix}-connection-*"]
        },
      ] &&
      length(jsondecode(aws_iam_role_policy.execution["gateway"].policy).Statement) == 4 &&
      # Only gateway token use may read a connection's client secret, and only where AgentCore keeps it.
      [for role, policy in aws_iam_role_policy.execution : role if strcontains(policy.policy, "secretsmanager:GetSecretValue") && strcontains(policy.policy, "bedrock-agentcore-identity!default/oauth2/")] == ["gateway"]
    )
    error_message = "Only the tool gateway role may read a connection's client secret, where AgentCore keeps it, under the install's own names."
  }

  # Only renewal may invoke the provisioner, and that is the only function renewal may invoke.
  assert {
    condition = (
      [
        for role, policy in aws_iam_role_policy.execution : role
        if strcontains(policy.policy, local.connection_provisioner_function_arn)
      ] == ["governor_renewal"] &&
      [
        for statement in jsondecode(aws_iam_role_policy.execution["governor_renewal"].policy).Statement : statement.Resource
        if contains(statement.Action, "lambda:InvokeFunction")
      ] == [[local.connection_provisioner_function_arn]] &&
      length(regexall("aws_lambda_permission\"\\s+\"connection_provisioner", join("\n", [for name in fileset(path.module, "*.tf") : file("${path.module}/${name}")]))) == 0
    )
    error_message = "Only renewal's role may invoke the connection provisioner, and no service is given permission to."
  }

  # The key policy. Administration stays with the account's IAM policies, exactly as under the default key
  # policy, so the key can still be described, its public half read, its policy changed and its deletion
  # scheduled by whoever manages it. The denials name only the private half's uses.
  assert {
    condition = (
      jsondecode(aws_kms_key.connection[0].policy).Statement[0] == {
        Sid       = "AccountAdministersTheKey"
        Effect    = "Allow"
        Principal = { AWS = "arn:${data.aws_partition.current.partition}:iam::${data.aws_caller_identity.current.account_id}:root" }
        Action    = "kms:*"
        Resource  = "*"
      } &&
      [for statement in jsondecode(aws_kms_key.connection[0].policy).Statement : statement.Effect] == ["Allow", "Deny", "Deny", "Deny"] &&
      toset(flatten([
        for statement in jsondecode(aws_kms_key.connection[0].policy).Statement : statement.Action
        if statement.Effect == "Deny"
      ])) == toset(["kms:Decrypt", "kms:ReEncryptFrom", "kms:ReEncryptTo"])
    )
    error_message = "The connection key's policy must leave administration to the account and deny only decryption and re-encryption."
  }

  assert {
    condition = (
      jsondecode(aws_kms_key.connection[0].policy).Statement[1] == {
        Sid       = "OnlyTheProvisionerDecrypts"
        Effect    = "Deny"
        Principal = { AWS = "*" }
        Action    = "kms:Decrypt"
        Resource  = "*"
        Condition = { ArnNotEquals = { "aws:PrincipalArn" = aws_iam_role.execution["connection_provisioner"].arn } }
      } &&
      jsondecode(aws_kms_key.connection[0].policy).Statement[2].Condition == {
        StringNotEquals = { "kms:EncryptionAlgorithm" = "RSAES_OAEP_SHA_256" }
      } &&
      !contains(keys(jsondecode(aws_kms_key.connection[0].policy).Statement[3]), "Condition")
    )
    error_message = "Decryption with the connection key must be denied to every principal but the provisioner's role and for every other algorithm, and re-encryption to all."
  }
}

run "denies_connection_key_decrypt_outside_the_provisioner_vpc" {
  command = plan

  variables {
    connection_provisioner_network = {
      subnet_ids = ["subnet-0example0a", "subnet-0example0b"]
    }
  }

  assert {
    condition = (
      jsondecode(aws_kms_key.connection[0].policy).Statement[4] == {
        Sid       = "OnlyTheProvisionerVpcDecrypts"
        Effect    = "Deny"
        Principal = { AWS = "*" }
        Action    = "kms:Decrypt"
        Resource  = "*"
        Condition = {
          StringNotEquals = { "aws:sourceVpc" = "vpc-0example0provisioner" }
        }
      }
    )
    error_message = "A restricted-network install must deny connection-key decryption unless the request came through an endpoint in the provisioner's VPC."
  }

  # AWS applies StringNotEquals when the request key is missing: model the rendered statement against a
  # public-endpoint request with no aws:sourceVpc, another VPC, and the provisioner's VPC respectively.
  assert {
    condition = (
      alltrue([
        for key, expected in jsondecode(aws_kms_key.connection[0].policy).Statement[4].Condition.StringNotEquals :
        lookup({}, key, null) != expected
      ]) &&
      alltrue([
        for key, expected in jsondecode(aws_kms_key.connection[0].policy).Statement[4].Condition.StringNotEquals :
        lookup({ "aws:sourceVpc" = "vpc-0another0vpc" }, key, null) != expected
      ]) &&
      !alltrue([
        for key, expected in jsondecode(aws_kms_key.connection[0].policy).Statement[4].Condition.StringNotEquals :
        lookup({ "aws:sourceVpc" = "vpc-0example0provisioner" }, key, null) != expected
      ])
    )
    error_message = "StringNotEquals must deny a public KMS request with no aws:sourceVpc and another VPC, but not the provisioner's VPC."
  }
}

run "creates_no_connection_key_for_discovery_only" {
  command = plan

  variables {
    discovery_only = true
    handler_contract = {
      backend_identity = "example-backend-identity"
      api_url          = "https://api.example.invalid"
    }
    interceptor_artifact = null
    tool_artifact        = null
    durable_execution    = null
    runtime              = null
  }

  assert {
    condition = (
      length(aws_kms_key.connection) == 0 &&
      length(data.external.connection_key_jwk) == 0 &&
      length(aws_lambda_function.connection_provisioner) == 0 &&
      length(aws_cloudwatch_log_group.connection_provisioner) == 0 &&
      !contains(keys(aws_iam_role.execution), "connection_provisioner") &&
      !contains(keys(aws_lambda_function.governor_renewal.environment[0].variables), "HYPERSHELL_CONNECTION_PROVISIONER_FUNCTION") &&
      !strcontains(aws_iam_role_policy.execution["governor_renewal"].policy, "lambda:InvokeFunction") &&
      !contains(keys(aws_lambda_function.governor_renewal.environment[0].variables), "HYPERSHELL_CONNECTION_ENCRYPTION_KEYS")
    )
    error_message = "A discovery-only install provisions no connections, so it has no connection key and publishes none."
  }
}

run "refuses_a_renewal_configuration_over_the_lambda_limit" {
  command = plan

  # A discovery-only install keeps every value known at plan time, so the size check can be exercised here.
  variables {
    discovery_only = true
    handler_contract = {
      backend_identity = "example-backend-identity"
      api_url          = "https://api.example.invalid/${join("", [for index in range(410) : "0123456789"])}"
    }
    interceptor_artifact = null
    tool_artifact        = null
    durable_execution    = null
    runtime              = null
  }

  expect_failures = [aws_lambda_function.governor_renewal]
}

run "schedules_lease_renewal" {
  command = plan

  assert {
    condition     = aws_lambda_function.governor_renewal.filename == var.governor_artifact.filename && aws_lambda_function.governor_renewal.runtime == var.governor_artifact.runtime && aws_lambda_function.governor_renewal.handler == var.governor_artifact.handler && contains(aws_lambda_function.governor_renewal.architectures, "arm64") && length(aws_lambda_function.governor_renewal.durable_config) == 0
    error_message = "Lease renewal must use a separate non-durable function with the Governor artifact contract."
  }

  assert {
    condition = (
      length(aws_lambda_function.governor_renewal.environment[0].variables) == 23 &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_CONNECTION_RECIPES"] == local.connection_recipes &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_CONNECTION_PROVISIONER_FUNCTION"] == "${var.name_prefix}-connection-provisioner" &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_CONNECTION_PROVISIONER_NETWORK"] == "open" &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_GOVERNOR_PROFILE"] == "governance" &&
      # A locally built Governor has no release version, so none is reported.
      !contains(keys(aws_lambda_function.governor_renewal.environment[0].variables), "HYPERSHELL_GOVERNOR_VERSION") &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_API_URL"] == var.handler_contract.api_url &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_AUTHORITY_KEYS"] == var.handler_contract.authority_keys &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_AUTHORITY_TABLE"] == aws_dynamodb_table.authority[0].name &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN"] == var.governor_credential_secret.secret_arn &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_GOVERNOR_MODE"] == "renew" &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_DISCOVERY_INTERVAL_MINUTES"] == "60" &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_INTERCEPTOR_ARN"] == aws_lambda_alias.interceptor[0].arn &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_ADMISSION_INTERCEPTOR_ARN"] == aws_lambda_alias.admission[0].arn &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_AWS_DNS_SUFFIX"] == data.aws_partition.current.dns_suffix &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_ENTRY_GATEWAY_ARN"] == aws_bedrockagentcore_gateway.entry[0].gateway_arn &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_ENTRY_GATEWAY_ID"] == aws_bedrockagentcore_gateway.entry[0].gateway_id &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_ENTRY_GATEWAY_URL"] == aws_bedrockagentcore_gateway.entry[0].gateway_url &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_GRANT_TABLE"] == aws_dynamodb_table.grants[0].name &&
      jsondecode(aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_RUNTIME_ARNS"]) == [aws_bedrockagentcore_agent_runtime.agent[0].agent_runtime_arn] &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_PRIVATE_NETWORK_VPC_ID"] == var.private_network.vpc_id &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_RUN_CANCEL_URL"] == aws_lambda_function_url.cancel[0].function_url &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_GRANT_SNAPSHOT_VALID_FOR_SECONDS"] == "600"
    )
    error_message = "The renewal function must receive only its renewal, discovery, entry response, local grant-sync, and held-run authority coordinates."
  }

  assert {
    condition = (
      aws_lambda_invocation.initial_grant_sync[0].function_name == aws_lambda_function.governor_renewal.function_name &&
      aws_lambda_invocation.initial_grant_sync[0].lifecycle_scope == "CREATE_ONLY"
    )
    error_message = "The renewal Governor must populate the first local grant snapshot when the full profile starts."
  }

  assert {
    condition = (
      time_sleep.renewal_iam_propagation[0].create_duration == "60s" &&
      length(regexall(
        "resource\\s+\"time_sleep\"\\s+\"renewal_iam_propagation\"\\s+\\{[^}]*triggers\\s*=\\s*\\{[^}]*sha256\\(aws_iam_role_policy\\.execution\\[\"governor_renewal\"\\]\\.policy\\)[^}]*sha256\\(aws_iam_role_policy\\.governor_renewal_entry_gateway\\[0\\]\\.policy\\)",
        replace(file("${path.module}/main.tf"), "\n", " ")
      )) == 1 &&
      length(regexall(
        "resource\\s+\"aws_lambda_invocation\"\\s+\"initial_grant_sync\"\\s+\\{.*depends_on\\s*=\\s*\\[[^]]*time_sleep\\.renewal_iam_propagation",
        replace(file("${path.module}/main.tf"), "\n", " ")
      )) == 1
    )
    error_message = "Renewal invocations must wait for both renewal role policies to propagate, and any change to either policy document must restart that wait."
  }

  assert {
    condition = (
      contains(keys(aws_lambda_function.governor_renewal.environment[0].variables), "HYPERSHELL_RENEWAL_POLICY_SHA256") &&
      length(regexall(
        "HYPERSHELL_RENEWAL_POLICY_SHA256\\s*=\\s*sha256\\(jsonencode\\(time_sleep\\.renewal_iam_propagation\\[0\\]\\.triggers\\)\\)",
        file("${path.module}/main.tf")
      )) == 1 &&
      length(regexall(
        "resource\\s+\"aws_lambda_function\"\\s+\"governor_renewal\"\\s+\\{.*?depends_on\\s*=\\s*\\[[^]]*time_sleep\\.renewal_iam_propagation",
        replace(file("${path.module}/main.tf"), "\n", " ")
      )) == 1
    )
    error_message = "The full-profile renewal configuration must land only after the IAM wait, and a policy change must roll it again, so no execution environment calls UpdateGateway with unpropagated policies."
  }

  assert {
    condition     = aws_lambda_function.governor_renewal.timeout >= 120
    error_message = "The renewal function timeout must cover a paginated discovery scan."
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

run "allows_recurring_discovery_to_be_disabled" {
  command = plan

  variables {
    discovery_interval_minutes = 0
  }

  assert {
    condition     = aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_DISCOVERY_INTERVAL_MINUTES"] == "0"
    error_message = "A zero discovery interval must disable only recurring scans."
  }
}

run "grants_only_the_discovery_reads_used_by_the_scanner" {
  command = plan

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_role_policy.execution["governor_renewal"].policy).Statement : statement
      if statement.Effect == "Allow" &&
      toset(statement.Action) == toset([
        "bedrock-agentcore:GetAgentRuntime",
        "bedrock-agentcore:GetGateway",
        "bedrock-agentcore:GetGatewayTarget",
        "bedrock-agentcore:GetHarness",
        "bedrock-agentcore:GetResourcePolicy",
        "bedrock-agentcore:ListAgentRuntimeEndpoints",
        "bedrock-agentcore:ListAgentRuntimes",
        "bedrock-agentcore:ListApiKeyCredentialProviders",
        "bedrock-agentcore:ListBrowsers",
        "bedrock-agentcore:ListCodeInterpreters",
        "bedrock-agentcore:ListGatewayRateLimits",
        "bedrock-agentcore:ListGatewayRules",
        "bedrock-agentcore:ListGatewayTargets",
        "bedrock-agentcore:ListGateways",
        "bedrock-agentcore:ListHarnessEndpoints",
        "bedrock-agentcore:ListHarnessVersions",
        "bedrock-agentcore:ListHarnesses",
        "bedrock-agentcore:ListMemories",
        "bedrock-agentcore:ListOauth2CredentialProviders",
        "bedrock-agentcore:ListPaymentCredentialProviders",
        "bedrock-agentcore:ListPolicyEngines",
        "bedrock-agentcore:ListPolicies",
        "bedrock-agentcore:ListWorkloadIdentities",
        "bedrock:ListFoundationModels",
        "bedrock:ListInferenceProfiles",
        "ec2:DescribeSubnets",
        "iam:GetPolicy",
        "iam:GetPolicyVersion",
        "iam:GetRolePolicy",
        "iam:ListAttachedRolePolicies",
        "iam:ListRolePolicies",
        "lambda:GetAlias",
        "lambda:GetFunctionCodeSigningConfig",
        "lambda:GetFunctionConfiguration",
      ]) &&
      statement.Resource == ["*"]
    ]) != null
    error_message = "The renewal function must receive exactly the discovery reads used by the scanner."
  }
}

run "grants_only_the_authority_calls_used_by_renewal" {
  command = plan

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_role_policy.execution["governor_renewal"].policy).Statement : statement
      if statement.Effect == "Allow" &&
      toset(statement.Action) == toset(jsondecode(file("${path.module}/renewal-authority-actions.json"))) &&
      statement.Resource == [aws_dynamodb_table.authority[0].arn]
    ]) != null
    error_message = "Renewal must receive exactly the authority-table calls used for held reports and approval application."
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
    condition     = length(aws_bedrockagentcore_gateway.tools[0].policy_engine_configuration) == 1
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

run "refuses_unpublished_interceptor_alias_version" {
  command = plan

  variables {
    interceptor_alias_version = "$LATEST"
  }

  expect_failures = [var.interceptor_alias_version]
}

run "refuses_unpublished_admission_alias_version" {
  command = plan

  variables {
    admission_alias_version = "$LATEST"
  }

  expect_failures = [var.admission_alias_version]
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

  expect_failures = [aws_bedrockagentcore_gateway_target.tools[0]]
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

run "uses_default_function_sizing" {
  command = plan

  assert {
    condition = (
      aws_lambda_function.interceptor[0].memory_size != null &&
      aws_lambda_function.interceptor[0].timeout != null &&
      aws_lambda_function.interceptor[0].memory_size == var.functions.interceptor.memory_mb &&
      aws_lambda_function.interceptor[0].timeout == var.functions.interceptor.timeout &&
      aws_lambda_function.governor.memory_size != null &&
      aws_lambda_function.governor.timeout != null &&
      aws_lambda_function.governor.memory_size == var.functions.governor.memory_mb &&
      aws_lambda_function.governor.timeout == var.functions.governor.timeout &&
      aws_lambda_function.governor_renewal.memory_size != null &&
      aws_lambda_function.governor_renewal.timeout != null &&
      aws_lambda_function.governor_renewal.memory_size == var.functions.governor_renewal.memory_mb &&
      aws_lambda_function.governor_renewal.timeout == var.functions.governor_renewal.timeout &&
      aws_lambda_function.tool_target[0].memory_size != null &&
      aws_lambda_function.tool_target[0].timeout != null &&
      aws_lambda_function.tool_target[0].memory_size == var.functions.tool_target.memory_mb &&
      aws_lambda_function.tool_target[0].timeout == var.functions.tool_target.timeout
    )
    error_message = "Every Lambda must apply its default memory and timeout settings."
  }
}

run "uses_configured_function_sizing" {
  command = plan

  variables {
    functions = {
      interceptor = {
        memory_mb = 640
        timeout   = 12
      }
      governor = {
        memory_mb = 1152
        timeout   = 840
      }
      governor_renewal = {
        memory_mb = 704
        timeout   = 36
      }
      tool_target = {
        memory_mb = 320
        timeout   = 15
      }
    }
  }

  assert {
    condition = (
      aws_lambda_function.interceptor[0].memory_size == var.functions.interceptor.memory_mb &&
      aws_lambda_function.interceptor[0].timeout == var.functions.interceptor.timeout &&
      aws_lambda_function.governor.memory_size == var.functions.governor.memory_mb &&
      aws_lambda_function.governor.timeout == var.functions.governor.timeout &&
      aws_lambda_function.governor_renewal.memory_size == var.functions.governor_renewal.memory_mb &&
      aws_lambda_function.governor_renewal.timeout == var.functions.governor_renewal.timeout &&
      aws_lambda_function.tool_target[0].memory_size == var.functions.tool_target.memory_mb &&
      aws_lambda_function.tool_target[0].timeout == var.functions.tool_target.timeout
    )
    error_message = "Every Lambda memory and timeout must come from its function settings."
  }
}

run "refuses_invalid_function_timeout" {
  command = plan

  variables {
    functions = {
      interceptor = {
        memory_mb = 512
        timeout   = 10
      }
      governor = {
        memory_mb = 1024
        timeout   = 901
      }
      governor_renewal = {
        memory_mb = 512
        timeout   = 30
      }
      tool_target = {
        memory_mb = 256
        timeout   = 10
      }
    }
  }

  expect_failures = [var.functions]
}

run "refuses_invalid_function_memory" {
  command = plan

  variables {
    functions = {
      interceptor = {
        memory_mb = 512
        timeout   = 10
      }
      governor = {
        memory_mb = 1024
        timeout   = 900
      }
      governor_renewal = {
        memory_mb = 512
        timeout   = 30
      }
      tool_target = {
        memory_mb = 127
        timeout   = 10
      }
    }
  }

  expect_failures = [var.functions]
}

run "plans_entry_admission_and_runtime_closure" {
  command = plan

  assert {
    condition = (
      length(aws_bedrockagentcore_gateway.entry) == 1 &&
      aws_bedrockagentcore_gateway.entry[0].authorizer_type == "NONE" &&
      length(aws_bedrockagentcore_gateway.entry[0].authorizer_configuration) == 0 &&
      length(aws_bedrockagentcore_gateway.entry[0].interceptor_configuration) == 1 &&
      toset(aws_bedrockagentcore_gateway.entry[0].interceptor_configuration[0].interception_points) == toset(["REQUEST", "RESPONSE"]) &&
      aws_bedrockagentcore_gateway.entry[0].interceptor_configuration[0].interceptor[0].lambda[0].arn == aws_lambda_alias.admission[0].arn &&
      aws_bedrockagentcore_gateway.entry[0].interceptor_configuration[0].input_configuration[0].pass_request_headers
    )
    error_message = "The full profile must create one NONE-authorized entry Gateway whose only interceptor is the validating admission function, on requests and on responses as the Governor keeps it."
  }

  assert {
    condition = (
      aws_bedrockagentcore_gateway_target.entry[0].gateway_identifier == aws_bedrockagentcore_gateway.entry[0].gateway_id &&
      aws_bedrockagentcore_gateway_target.entry[0].description == "HyperShell governed entry" &&
      aws_bedrockagentcore_gateway_target.entry[0].target_configuration[0].http[0].agentcore_runtime[0].arn == aws_bedrockagentcore_agent_runtime.agent[0].agent_runtime_arn &&
      aws_bedrockagentcore_gateway_target.entry[0].target_configuration[0].http[0].agentcore_runtime[0].qualifier == "DEFAULT" &&
      length(aws_bedrockagentcore_gateway_target.entry[0].credential_provider_configuration[0].gateway_iam_role) == 1 &&
      one(aws_bedrockagentcore_gateway_target.entry[0].credential_provider_configuration[0].gateway_iam_role).service == null &&
      one(aws_bedrockagentcore_gateway_target.entry[0].credential_provider_configuration[0].gateway_iam_role).region == null &&
      toset(aws_bedrockagentcore_gateway_target.entry[0].metadata_configuration[0].allowed_request_headers) == toset([
        "X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token",
      ])
    )
    error_message = "The native Runtime target must use the empty Gateway role block and only admission's run-token header."
  }

  assert {
    condition = (
      length(aws_bedrockagentcore_agent_runtime.agent[0].authorizer_configuration) == 0 &&
      toset(aws_bedrockagentcore_agent_runtime.agent[0].request_header_configuration[0].request_header_allowlist) == toset([
        "X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token",
      ])
    )
    error_message = "The Runtime must remain IAM-authenticated and forward only admission's run-token header."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_bedrockagentcore_resource_policy.runtime[0].policy).Statement : statement
      if statement.Effect == "Deny" &&
      statement.Action == "bedrock-agentcore:InvokeAgentRuntime*" &&
      statement.Principal == "*" &&
      statement.Resource == aws_bedrockagentcore_agent_runtime.agent[0].agent_runtime_arn &&
      statement.Condition.ArnNotEquals["aws:PrincipalArn"] == aws_iam_role.execution["entry_gateway"].arn
    ]) != null
    error_message = "Every direct Runtime invocation must be refused unless it comes from the entry Gateway role."
  }

  assert {
    condition = (
      output.entry_gateway_arn == aws_bedrockagentcore_gateway.entry[0].gateway_arn &&
      output.entry_gateway_url == aws_bedrockagentcore_gateway.entry[0].gateway_url &&
      output.cancel_function_url == aws_lambda_function_url.cancel[0].function_url &&
      output.governor_function_name == aws_lambda_function.governor.function_name &&
      output.governor_renewal_function_name == aws_lambda_function.governor_renewal.function_name &&
      output.authority_table_name == aws_dynamodb_table.authority[0].name
    )
    error_message = "The live handoff outputs must expose only the deployed invocation coordinates."
  }

  assert {
    condition = length(regexall(
      "resource\\s+\"aws_lambda_invocation\"\\s+\"initial_grant_sync\"\\s+\\{.*depends_on\\s*=\\s*\\[[^]]*aws_bedrockagentcore_gateway_target\\.entry,[^]]*aws_bedrockagentcore_gateway_target\\.governed,",
      replace(file("${path.module}/main.tf"), "\n", " ")
    )) == 1
    error_message = "The initial grant sync must wait for every entry Gateway target."
  }
}

run "governs_two_existing_runtimes_without_creating_one" {
  command = plan

  variables {
    runtime                 = null
    governor_invoke_runtime = false
    governed_runtimes = [
      {
        arn = "arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/first"
      },
      {
        arn           = "arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/second"
        endpoint_name = "LIVE"
      },
    ]
  }

  assert {
    condition = (
      length(aws_bedrockagentcore_agent_runtime.agent) == 0 &&
      length(aws_bedrockagentcore_resource_policy.runtime) == 0 &&
      length(aws_bedrockagentcore_gateway_target.entry) == 0
    )
    error_message = "The install-owned Runtime and its target must be absent unless its optional artifact is supplied."
  }

  assert {
    condition = (
      length(aws_bedrockagentcore_gateway_target.governed) == 2 &&
      # Set explicitly: without one, AWS fills in the runtime's own description and every apply reports drift.
      alltrue([for target in aws_bedrockagentcore_gateway_target.governed : target.description == "HyperShell governed entry"]) &&
      aws_bedrockagentcore_gateway_target.governed["arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/first"].target_configuration[0].http[0].agentcore_runtime[0].arn == "arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/first" &&
      aws_bedrockagentcore_gateway_target.governed["arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/first"].target_configuration[0].http[0].agentcore_runtime[0].qualifier == "DEFAULT" &&
      one(aws_bedrockagentcore_gateway_target.governed["arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/first"].credential_provider_configuration[0].gateway_iam_role).service == null &&
      one(aws_bedrockagentcore_gateway_target.governed["arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/first"].credential_provider_configuration[0].gateway_iam_role).region == null &&
      toset(aws_bedrockagentcore_gateway_target.governed["arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/first"].metadata_configuration[0].allowed_request_headers) == toset(["X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token"]) &&
      aws_bedrockagentcore_gateway_target.governed["arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/second"].target_configuration[0].http[0].agentcore_runtime[0].arn == "arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/second" &&
      aws_bedrockagentcore_gateway_target.governed["arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/second"].target_configuration[0].http[0].agentcore_runtime[0].qualifier == "LIVE" &&
      one(aws_bedrockagentcore_gateway_target.governed["arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/second"].credential_provider_configuration[0].gateway_iam_role).service == null &&
      one(aws_bedrockagentcore_gateway_target.governed["arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/second"].credential_provider_configuration[0].gateway_iam_role).region == null &&
      toset(aws_bedrockagentcore_gateway_target.governed["arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/second"].metadata_configuration[0].allowed_request_headers) == toset(["X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token"])
    )
    error_message = "Each governed Runtime must receive one native entry target with its selected endpoint and empty Gateway role block."
  }

  assert {
    condition = (
      toset(values(jsondecode(aws_lambda_function.admission[0].environment[0].variables["HYPERSHELL_GOVERNED_RUNTIMES"]))) == toset([
        "arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/first",
        "arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/second",
      ]) &&
      jsondecode(aws_lambda_function.cancel[0].environment[0].variables["HYPERSHELL_RUNTIME_ENDPOINTS"]) == {
        "arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/first"  = "DEFAULT"
        "arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/second" = "LIVE"
      } &&
      toset(jsondecode(aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_RUNTIME_ARNS"])) == toset([
        "arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/first",
        "arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/second",
      ]) &&
      !contains(keys(aws_lambda_function.admission[0].environment[0].variables), "HYPERSHELL_RUNTIME_ARN") &&
      !contains(keys(aws_lambda_function.governor.environment[0].variables), "HYPERSHELL_RUNTIME_ARN") &&
      !contains(keys(aws_lambda_function.governor_renewal.environment[0].variables), "HYPERSHELL_RUNTIME_ARN") &&
      !contains(keys(aws_lambda_function.cancel[0].environment[0].variables), "HYPERSHELL_RUNTIME_ARN")
    )
    error_message = "Admission and grant renewal must receive only the declared governed Runtime set when no install-owned Runtime exists."
  }

  assert {
    condition = toset(flatten([
      for statement in jsondecode(aws_iam_role_policy.entry_gateway_runtime[0].policy).Statement : statement.Resource
      ])) == toset([
      "arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/first",
      "arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/first/runtime-endpoint/*",
      "arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/second",
      "arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/second/runtime-endpoint/*",
    ])
    error_message = "The entry Gateway may invoke every and only declared governed Runtime."
  }

  assert {
    condition = toset(flatten([
      for statement in jsondecode(aws_iam_role_policy.cancel_runtime[0].policy).Statement : [
        for action in statement.Action : [for resource in statement.Resource : "${action}|${resource}"]
      ]
      ])) == toset([
      "bedrock-agentcore:StopRuntimeSession|arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/first",
      "bedrock-agentcore:StopRuntimeSession|arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/first/runtime-endpoint/*",
      "bedrock-agentcore:StopRuntimeSession|arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/second",
      "bedrock-agentcore:StopRuntimeSession|arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/second/runtime-endpoint/*",
    ])
    error_message = "Cancellation may stop sessions on every and only declared governed Runtime."
  }

  assert {
    condition = output.runtime_closure_configuration == {
      entry_gateway_role_arn = aws_iam_role.execution["entry_gateway"].arn
      request_header_allowlist = [
        "X-Amzn-Bedrock-AgentCore-Runtime-Custom-Run-Token",
      ]
    }
    error_message = "The full install must expose exactly the values a Runtime owner needs to apply the separate closure module."
  }

  assert {
    condition = jsonencode(output.governed_runtime_targets) == jsonencode({
      "arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/first" = {
        target_name     = "${var.names.entry_gateway_target}-${substr(sha256("arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/first"), 0, 12)}"
        invocation_path = "/${var.names.entry_gateway_target}-${substr(sha256("arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/first"), 0, 12)}/invocations"
      }
      "arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/second" = {
        target_name     = "${var.names.entry_gateway_target}-${substr(sha256("arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/second"), 0, 12)}"
        invocation_path = "/${var.names.entry_gateway_target}-${substr(sha256("arn:aws:bedrock-agentcore:us-east-2:123456789012:runtime/second"), 0, 12)}/invocations"
      }
    })
    error_message = "Each existing Runtime must expose its deterministic caller address from the configured entry target prefix and Runtime ARN."
  }
}

run "publishes_the_in_account_run_token_issuer" {
  command = plan

  assert {
    condition = (
      aws_s3_bucket_public_access_block.run_token_issuer[0].block_public_acls &&
      aws_s3_bucket_public_access_block.run_token_issuer[0].block_public_policy &&
      aws_s3_bucket_public_access_block.run_token_issuer[0].ignore_public_acls &&
      aws_s3_bucket_public_access_block.run_token_issuer[0].restrict_public_buckets
    )
    error_message = "The run-token issuer bucket must refuse every public access path."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_s3_bucket_policy.run_token_issuer[0].policy).Statement : statement
      if statement.Effect == "Allow" &&
      statement.Principal.Service == "cloudfront.amazonaws.com" &&
      statement.Action == "s3:GetObject" &&
      statement.Resource == "${aws_s3_bucket.run_token_issuer[0].arn}/*" &&
      statement.Condition.StringEquals["AWS:SourceArn"] == aws_cloudfront_distribution.run_token_issuer[0].arn
    ]) != null
    error_message = "Only this CloudFront distribution may read issuer objects."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_s3_bucket_policy.run_token_issuer[0].policy).Statement : statement
      if statement.Effect == "Allow" &&
      try(statement.Principal.AWS, "") == data.aws_iam_session_context.current.issuer_arn &&
      statement.Action == "s3:GetObject" &&
      try(toset(statement.Resource), toset([statement.Resource])) == toset([
        "${aws_s3_bucket.run_token_issuer[0].arn}/.well-known/openid-configuration",
        "${aws_s3_bucket.run_token_issuer[0].arn}/.well-known/jwks.json",
      ])
    ]) != null
    error_message = "The deployment identity may read only the two issuer documents that Terraform reconciles."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_s3_bucket_policy.run_token_issuer[0].policy).Statement : statement
      if statement.Effect == "Deny" &&
      statement.Principal == "*" &&
      statement.Action == "s3:GetObject" &&
      statement.Resource == "${aws_s3_bucket.run_token_issuer[0].arn}/*" &&
      try(statement.Condition.StringNotEquals["AWS:SourceArn"], "") == aws_cloudfront_distribution.run_token_issuer[0].arn &&
      try(statement.Condition.ArnNotEquals["aws:PrincipalArn"], "") == data.aws_iam_session_context.current.issuer_arn
    ]) != null
    error_message = "Issuer objects must refuse direct readers except this CloudFront distribution and the deployment identity used for object reconciliation."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_s3_bucket_policy.run_token_issuer[0].policy).Statement : statement
      if statement.Effect == "Deny" &&
      try(statement.Principal.AWS, "") == data.aws_iam_session_context.current.issuer_arn &&
      statement.Action == "s3:GetObject" &&
      try(toset(statement.NotResource), toset([])) == toset([
        "${aws_s3_bucket.run_token_issuer[0].arn}/.well-known/openid-configuration",
        "${aws_s3_bucket.run_token_issuer[0].arn}/.well-known/jwks.json",
      ])
    ]) != null
    error_message = "The deployment identity must remain denied from reading every other issuer-bucket object."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_s3_bucket_policy.run_token_issuer[0].policy).Statement : statement
      if statement.Effect == "Deny" &&
      statement.Principal == "*" &&
      statement.Action == "s3:ListBucket" &&
      statement.Resource == aws_s3_bucket.run_token_issuer[0].arn &&
      try(statement.Condition.StringNotEquals["AWS:SourceArn"], "") == aws_cloudfront_distribution.run_token_issuer[0].arn &&
      try(statement.Condition.ArnNotEquals["aws:PrincipalArn"], "") == data.aws_iam_session_context.current.issuer_arn
    ]) != null
    error_message = "The issuer bucket must refuse every direct listing except this CloudFront distribution and the deployment identity, which needs HeadBucket so refresh and destroy keep the bucket in state."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_s3_bucket_policy.run_token_issuer[0].policy).Statement : statement
      if statement.Effect == "Deny" &&
      statement.Principal == "*" &&
      try(toset(statement.Action), toset([statement.Action])) == toset(["s3:DeleteObject", "s3:PutObject"]) &&
      statement.Resource == "${aws_s3_bucket.run_token_issuer[0].arn}/*" &&
      try(statement.Condition.ArnNotEquals["aws:PrincipalArn"], "") == data.aws_iam_session_context.current.issuer_arn
    ]) != null
    error_message = "Only the deployment identity may replace issuer objects."
  }

  assert {
    condition = (
      one(aws_cloudfront_distribution.run_token_issuer[0].origin).domain_name == aws_s3_bucket.run_token_issuer[0].bucket_regional_domain_name &&
      one(aws_cloudfront_distribution.run_token_issuer[0].origin).origin_access_control_id == aws_cloudfront_origin_access_control.run_token_issuer[0].id &&
      aws_cloudfront_distribution.run_token_issuer[0].default_cache_behavior[0].viewer_protocol_policy == "https-only"
    )
    error_message = "The in-account issuer must be served only through signed HTTPS CloudFront reads."
  }

  assert {
    condition = (
      jsondecode(aws_s3_object.run_token_discovery[0].content).issuer == local.run_token_issuer &&
      jsondecode(aws_s3_object.run_token_discovery[0].content).jwks_uri == "${local.run_token_issuer}/.well-known/jwks.json"
    )
    error_message = "The discovery document must name this in-account issuer and its JWKS."
  }

  assert {
    condition = (
      local.run_token_jwk_metadata == {
        alg = "ES256"
        crv = "P-256"
        kty = "EC"
        use = "sig"
      } &&
      aws_s3_object.run_token_jwks[0].key == ".well-known/jwks.json" &&
      aws_s3_object.run_token_jwks[0].content_type == "application/json"
    )
    error_message = "The published JWKS must contain exactly the local KMS P-256 signing key."
  }
}

run "plans_local_run_authority_boundaries" {
  command = plan

  assert {
    condition = (
      aws_kms_key.run_token[0].customer_master_key_spec == "ECC_NIST_P256" &&
      aws_kms_key.run_token[0].key_usage == "SIGN_VERIFY" &&
      aws_kms_key.run_token[0].multi_region == false
    )
    error_message = "Run tokens must use one local single-Region P-256 signing key."
  }

  assert {
    condition = (
      aws_dynamodb_table.grants[0].hash_key == "runtime_arn" &&
      aws_dynamodb_table.grants[0].range_key == "record_key" &&
      one([for attribute in aws_dynamodb_table.grants[0].attribute : attribute if attribute.name == "runtime_arn" && attribute.type == "S"]) != null &&
      one([for attribute in aws_dynamodb_table.grants[0].attribute : attribute if attribute.name == "record_key" && attribute.type == "S"]) != null &&
      aws_dynamodb_table.grants[0].ttl[0].enabled &&
      aws_dynamodb_table.grants[0].ttl[0].attribute_name == "expires_at"
    )
    error_message = "The local grant table must hold replaceable Runtime snapshots and expire old rows."
  }

  assert {
    condition = (
      aws_lambda_function.admission[0].environment[0].variables["HYPERSHELL_GRANT_TABLE"] == aws_dynamodb_table.grants[0].name &&
      aws_lambda_function.admission[0].environment[0].variables["HYPERSHELL_AUTHORITY_TABLE"] == aws_dynamodb_table.authority[0].name &&
      aws_lambda_function.admission[0].environment[0].variables["HYPERSHELL_RUN_TOKEN_KEY_ID"] == aws_kms_key.run_token[0].key_id &&
      jsondecode(aws_lambda_function.admission[0].environment[0].variables["HYPERSHELL_GOVERNED_RUNTIMES"]) == {
        (var.names.entry_gateway_target) = aws_bedrockagentcore_agent_runtime.agent[0].agent_runtime_arn
      } &&
      aws_lambda_function.admission[0].environment[0].variables["HYPERSHELL_STS_DNS_SUFFIX"] == data.aws_partition.current.dns_suffix &&
      aws_lambda_function.admission[0].environment[0].variables["HYPERSHELL_RUN_TOKEN_VALID_FOR_SECONDS"] == "300" &&
      aws_lambda_function.admission[0].environment[0].variables["HYPERSHELL_LONGEST_CALL_SECONDS"] == "120"
    )
    error_message = "Admission must receive only its local grant, held-authority, signing-key, Runtime, and entry coordinates."
  }

  assert {
    condition = (
      aws_lambda_function_url.cancel[0].authorization_type == "AWS_IAM" &&
      aws_lambda_function.cancel[0].environment[0].variables["HYPERSHELL_INTERCEPTOR_MODE"] == "run-api" &&
      aws_lambda_function.cancel[0].environment[0].variables["HYPERSHELL_RUN_CONTROLLER_PRINCIPAL"] == aws_iam_role.execution["governor_renewal"].arn &&
      jsondecode(aws_lambda_function.cancel[0].environment[0].variables["HYPERSHELL_RUNTIME_ENDPOINTS"]) == {
        (aws_bedrockagentcore_agent_runtime.agent[0].agent_runtime_arn) = "DEFAULT"
      }
    )
    error_message = "The in-account run API must require native AWS IAM authentication and receive the install-owned Runtime endpoint."
  }

  assert {
    condition = (
      length(aws_iam_role_policy.governor_renewal_cancel) == 1 &&
      toset(flatten([
        for statement in jsondecode(aws_iam_role_policy.governor_renewal_cancel[0].policy).Statement : [
          for action in statement.Action : [for resource in statement.Resource : "${action}|${resource}"]
        ]
        ])) == toset([
        "lambda:InvokeFunctionUrl|${aws_lambda_function.cancel[0].arn}",
        "lambda:InvokeFunction|${aws_lambda_function.cancel[0].arn}",
      ]) &&
      jsondecode(aws_iam_role_policy.governor_renewal_cancel[0].policy).Statement[0].Condition.StringEquals["lambda:FunctionUrlAuthType"] == "AWS_IAM" &&
      jsondecode(aws_iam_role_policy.governor_renewal_cancel[0].policy).Statement[1].Condition.Bool["lambda:InvokedViaFunctionUrl"] == "true"
    )
    error_message = "Only renewal may invoke the cancellation function, and only through its IAM-authorized URL."
  }
}

run "grants_each_admission_action_to_only_its_role" {
  command = plan

  assert {
    condition = toset(flatten([
      for statement in jsondecode(aws_iam_role_policy.execution["entry_gateway"].policy).Statement : [
        for action in statement.Action : [for resource in statement.Resource : "${action}|${resource}"]
      ]
      ])) == toset([
      "lambda:InvokeFunction|${aws_lambda_alias.admission[0].arn}",
      ]) && toset(flatten([
        for statement in jsondecode(aws_iam_role_policy.entry_gateway_runtime[0].policy).Statement : [
          for action in statement.Action : [for resource in statement.Resource : "${action}|${resource}"]
        ]
      ])) == toset([
      "bedrock-agentcore:InvokeAgentRuntime*|${aws_bedrockagentcore_agent_runtime.agent[0].agent_runtime_arn}",
      "bedrock-agentcore:InvokeAgentRuntime*|${aws_bedrockagentcore_agent_runtime.agent[0].agent_runtime_arn}/runtime-endpoint/*",
    ])
    error_message = "The entry Gateway may invoke only admission and this Runtime."
  }

  assert {
    condition = toset(flatten([
      for statement in jsondecode(aws_iam_role_policy.execution["admission"].policy).Statement : [
        for action in statement.Action : [for resource in statement.Resource : "${action}|${resource}"]
      ]
      ])) == toset([
      "logs:CreateLogStream|${aws_cloudwatch_log_group.admission[0].arn}:*",
      "logs:PutLogEvents|${aws_cloudwatch_log_group.admission[0].arn}:*",
      "kms:Sign|${aws_kms_key.run_token[0].arn}",
      "dynamodb:GetItem|${aws_dynamodb_table.grants[0].arn}",
      "dynamodb:GetItem|${aws_dynamodb_table.authority[0].arn}",
      "dynamodb:Query|${aws_dynamodb_table.grants[0].arn}",
      "dynamodb:PutItem|${aws_dynamodb_table.authority[0].arn}",
      "dynamodb:UpdateItem|${aws_dynamodb_table.authority[0].arn}",
    ])
    error_message = "Admission may read current grants, record run state, and sign only with the local run-token key."
  }

  assert {
    condition = toset(flatten([
      for statement in jsondecode(aws_iam_role_policy.execution["interceptor"].policy).Statement : [
        for action in statement.Action : [for resource in statement.Resource : "${action}|${resource}"]
        if !startswith(action, "logs:")
      ]
      ])) == toset([
      "kms:GetPublicKey|${aws_kms_key.run_token[0].arn}",
      "dynamodb:GetItem|${aws_dynamodb_table.authority[0].arn}",
      "dynamodb:UpdateItem|${aws_dynamodb_table.authority[0].arn}",
    ])
    error_message = "Tool interception may read only the run-token public key and held run authority, and append each tool verdict to its run's row."
  }

  assert {
    condition = toset(flatten([
      for statement in jsondecode(aws_iam_role_policy.execution["cancel"].policy).Statement : [
        for action in statement.Action : [for resource in statement.Resource : "${action}|${resource}"]
      ]
      ])) == toset([
      "logs:CreateLogStream|${aws_cloudwatch_log_group.cancel[0].arn}:*",
      "logs:PutLogEvents|${aws_cloudwatch_log_group.cancel[0].arn}:*",
      "dynamodb:GetItem|${aws_dynamodb_table.authority[0].arn}",
      "dynamodb:UpdateItem|${aws_dynamodb_table.authority[0].arn}",
      ]) && toset(flatten([
        for statement in jsondecode(aws_iam_role_policy.cancel_runtime[0].policy).Statement : [
          for action in statement.Action : [for resource in statement.Resource : "${action}|${resource}"]
        ]
      ])) == toset([
      "bedrock-agentcore:StopRuntimeSession|${aws_bedrockagentcore_agent_runtime.agent[0].agent_runtime_arn}",
      "bedrock-agentcore:StopRuntimeSession|${aws_bedrockagentcore_agent_runtime.agent[0].agent_runtime_arn}/runtime-endpoint/*",
    ])
    error_message = "The run API may only read and update run state, write its logs, and stop this Runtime session."
  }

  assert {
    condition = toset(flatten([
      for statement in jsondecode(aws_iam_role_policy.execution["governor_renewal"].policy).Statement : [
        for action in statement.Action : [for resource in statement.Resource : "${action}|${resource}"]
      ]
      ])) == toset([
      "logs:CreateLogStream|${aws_cloudwatch_log_group.governor_renewal.arn}:*",
      "logs:PutLogEvents|${aws_cloudwatch_log_group.governor_renewal.arn}:*",
      "lambda:InvokeFunction|${local.connection_provisioner_function_arn}",
      "secretsmanager:GetSecretValue|${var.governor_credential_secret.secret_arn}",
      "kms:Decrypt|${var.governor_credential_secret.kms_key_arn}",
      "bedrock-agentcore:GetAgentRuntime|*",
      "bedrock-agentcore:GetGateway|*",
      "bedrock-agentcore:GetGatewayTarget|*",
      "bedrock-agentcore:GetHarness|*",
      "bedrock-agentcore:GetResourcePolicy|*",
      "bedrock-agentcore:ListAgentRuntimeEndpoints|*",
      "bedrock-agentcore:ListAgentRuntimes|*",
      "bedrock-agentcore:ListApiKeyCredentialProviders|*",
      "bedrock-agentcore:ListBrowsers|*",
      "bedrock-agentcore:ListCodeInterpreters|*",
      "bedrock-agentcore:ListGatewayRateLimits|*",
      "bedrock-agentcore:ListGatewayRules|*",
      "bedrock-agentcore:ListGatewayTargets|*",
      "bedrock-agentcore:ListGateways|*",
      "bedrock-agentcore:ListHarnessEndpoints|*",
      "bedrock-agentcore:ListHarnessVersions|*",
      "bedrock-agentcore:ListHarnesses|*",
      "bedrock-agentcore:ListMemories|*",
      "bedrock-agentcore:ListOauth2CredentialProviders|*",
      "bedrock-agentcore:ListPaymentCredentialProviders|*",
      "bedrock-agentcore:ListPolicies|*",
      "bedrock-agentcore:ListPolicyEngines|*",
      "bedrock-agentcore:ListWorkloadIdentities|*",
      "bedrock:ListFoundationModels|*",
      "bedrock:ListInferenceProfiles|*",
      "ec2:DescribeSubnets|*",
      "dynamodb:DeleteItem|${aws_dynamodb_table.grants[0].arn}",
      "dynamodb:GetItem|${aws_dynamodb_table.authority[0].arn}",
      "dynamodb:GetItem|${aws_dynamodb_table.grants[0].arn}",
      "dynamodb:PutItem|${aws_dynamodb_table.grants[0].arn}",
      "dynamodb:Query|${aws_dynamodb_table.grants[0].arn}",
      "dynamodb:Scan|${aws_dynamodb_table.authority[0].arn}",
      "dynamodb:UpdateItem|${aws_dynamodb_table.authority[0].arn}",
      "lambda:GetAlias|*",
      "lambda:GetFunctionCodeSigningConfig|*",
      "lambda:GetFunctionConfiguration|*",
      "iam:GetPolicy|*",
      "iam:GetPolicyVersion|*",
      "iam:GetRolePolicy|*",
      "iam:ListAttachedRolePolicies|*",
      "iam:ListRolePolicies|*",
      ]) && toset(flatten([
        for statement in jsondecode(aws_iam_role_policy.governor_renewal_entry_gateway[0].policy).Statement : [
          for action in statement.Action : [for resource in statement.Resource : "${action}|${resource}"]
        ]
      ])) == toset([
      "bedrock-agentcore:CreateGateway|*",
      "bedrock-agentcore:GetGateway|${aws_bedrockagentcore_gateway.entry[0].gateway_arn}",
      "bedrock-agentcore:InvokeGateway|${aws_bedrockagentcore_gateway.entry[0].gateway_arn}",
      "bedrock-agentcore:UpdateGateway|${aws_bedrockagentcore_gateway.entry[0].gateway_arn}",
      "iam:PassRole|${aws_iam_role.execution["entry_gateway"].arn}",
    ])
    error_message = "Renewal may use only its registration, discovery, entry response, local grant-snapshot, held-run authority, decryption, and logging calls."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_role_policy.governor_renewal_entry_gateway[0].policy).Statement : statement
      if toset(statement.Action) == toset(["iam:PassRole"]) &&
      statement.Resource == [aws_iam_role.execution["entry_gateway"].arn] &&
      statement.Condition.StringEquals["iam:PassedToService"] == "bedrock-agentcore.amazonaws.com"
    ]) != null
    error_message = "Renewal may pass only the entry Gateway role and only to the AgentCore service."
  }

  assert {
    condition = one([
      for statement in jsondecode(aws_iam_role_policy.governor_renewal_entry_gateway[0].policy).Statement : statement
      if statement.Resource == ["*"]
    ]).Action == ["bedrock-agentcore:CreateGateway"]
    error_message = "UpdateGateway authorizes CreateGateway, which has no resource type; only that action may be granted on every resource."
  }
}

run "records_legacy_full_profile_state" {
  command   = apply
  state_key = "full-profile-migration"

  module {
    source = "./tests/fixtures/legacy-full-profile"
  }
}

run "preserves_legacy_full_profile_resources" {
  command   = plan
  state_key = "full-profile-migration"

  assert {
    condition = (
      aws_cloudwatch_log_group.interceptor[0].id == run.records_legacy_full_profile_state.moved_resource_ids.interceptor_log_group &&
      aws_cloudwatch_log_group.tool_target[0].id == run.records_legacy_full_profile_state.moved_resource_ids.tool_log_group &&
      aws_dynamodb_table.authority[0].id == run.records_legacy_full_profile_state.moved_resource_ids.authority_table &&
      aws_lambda_function.interceptor[0].id == run.records_legacy_full_profile_state.moved_resource_ids.interceptor_function &&
      aws_lambda_function.tool_target[0].id == run.records_legacy_full_profile_state.moved_resource_ids.tool_function &&
      aws_bedrockagentcore_agent_runtime.agent[0].agent_runtime_id == run.records_legacy_full_profile_state.moved_resource_ids.runtime &&
      aws_bedrockagentcore_resource_policy.runtime[0].resource_arn == run.records_legacy_full_profile_state.moved_resource_ids.runtime_policy &&
      aws_bedrockagentcore_gateway.tools[0].gateway_id == run.records_legacy_full_profile_state.moved_resource_ids.gateway &&
      aws_bedrockagentcore_gateway_target.tools[0].target_id == run.records_legacy_full_profile_state.moved_resource_ids.gateway_target
    )
    error_message = "The default full profile must preserve every resource whose address became conditional."
  }

  assert {
    condition = (
      aws_lambda_function.interceptor[0].publish &&
      aws_lambda_alias.interceptor[0].function_version == aws_lambda_function.interceptor[0].version &&
      aws_bedrockagentcore_gateway.tools[0].name == var.names.gateway &&
      aws_bedrockagentcore_gateway.tools[0].protocol_type == "MCP" &&
      aws_bedrockagentcore_gateway.tools[0].role_arn == aws_iam_role.execution["gateway"].arn &&
      aws_bedrockagentcore_gateway.tools[0].authorizer_type == "CUSTOM_JWT" &&
      aws_bedrockagentcore_gateway.tools[0].authorizer_configuration[0].custom_jwt_authorizer[0].discovery_url == local.run_token_discovery_url &&
      toset(aws_bedrockagentcore_gateway.tools[0].authorizer_configuration[0].custom_jwt_authorizer[0].allowed_audience) == toset([var.run_token_authorizer.tool_gateway_audience]) &&
      toset(aws_bedrockagentcore_gateway.tools[0].interceptor_configuration[0].interception_points) == toset(["REQUEST"]) &&
      aws_bedrockagentcore_gateway.tools[0].interceptor_configuration[0].interceptor[0].lambda[0].arn == aws_lambda_alias.interceptor[0].arn &&
      aws_bedrockagentcore_gateway.tools[0].interceptor_configuration[0].input_configuration[0].pass_request_headers &&
      length(aws_bedrockagentcore_gateway.tools[0].policy_engine_configuration) == 0
    )
    error_message = "The one-time alias switch must carry the complete existing Gateway configuration and preserve the Gateway resource."
  }
}

run "discovery_only_uses_a_published_governor_package" {
  command = plan

  variables {
    discovery_only    = true
    governor_artifact = null
    governor_package = {
      version = "v0.1.1"
      sha256  = "be3649e9420f05ab7383b5f9ac1cb1a11a9da27276f8a8de3f1bdd104744b365"
    }
  }

  assert {
    condition = (
      data.external.governor_package[0].query.version == "v0.1.1" &&
      data.external.governor_package[0].query.sha256 == "be3649e9420f05ab7383b5f9ac1cb1a11a9da27276f8a8de3f1bdd104744b365"
    )
    error_message = "The package download must be asked for the requested version and hash."
  }

  assert {
    condition = alltrue([
      for function in [aws_lambda_function.governor, aws_lambda_function.governor_renewal] :
      function.filename == ".terraform/hypershell/hypershell-agentcore-governor-v0.1.1-arm64.zip" &&
      function.source_code_hash == "wVxG5k4q/HNi06qZE3cFgg6Yt+nAyjoW+JY0+8kDx5Y=" &&
      function.handler == "bootstrap" &&
      function.runtime == "provided.al2023"
    ])
    error_message = "Both Governor functions must run the verified published package."
  }

  assert {
    condition     = aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_GOVERNOR_VERSION"] == "v0.1.1"
    error_message = "The renewal function must report the published package's release version."
  }
}

run "refuses_both_a_governor_package_and_a_local_artifact" {
  command = plan

  variables {
    governor_package = {
      version = "v0.1.0"
      sha256  = "c15c46e64e2afc7362d3aa99137705820e98b7e9c0ca3a16f89634fbc903c796"
    }
  }

  expect_failures = [var.governor_package]
}

run "refuses_neither_a_governor_package_nor_a_local_artifact" {
  command = plan

  variables {
    governor_artifact = null
  }

  expect_failures = [var.governor_package]
}

run "refuses_a_malformed_governor_package" {
  command = plan

  variables {
    governor_artifact = null
    governor_package = {
      version = "v0.1"
      sha256  = "not-a-hash"
    }
  }

  expect_failures = [var.governor_package]
}

# A region-only discovery install: names, renewal interval, backend identity and the credential secret all have
# defaults. The full-profile inputs below are nulled only because this file sets them for the other runs.
run "plans_discovery_only_from_defaults" {
  command = plan

  variables {
    discovery_only                    = true
    names                             = {}
    governor_renewal_interval_minutes = null
    handler_contract                  = { api_url = "https://api.example.invalid" }
    governor_credential_secret        = {}

    interceptor_artifact = null
    tool_artifact        = null
    durable_execution    = null
    runtime              = null
    run_token_authorizer = null
    tools                = []
  }

  assert {
    condition = (
      aws_lambda_function.governor.function_name == "hypershell-governor" &&
      aws_iam_role.execution["governor"].name == "hypershell-governor" &&
      aws_cloudwatch_log_group.governor.name == "/aws/lambda/hypershell-governor" &&
      aws_lambda_function.governor_renewal.function_name == "hypershell-governor-renewal" &&
      aws_iam_role.execution["governor_renewal"].name == "hypershell-governor-renewal" &&
      aws_iam_role_policy.execution["governor_renewal"].name == "hypershell-governor-renewal" &&
      aws_cloudwatch_log_group.governor_renewal.name == "/aws/lambda/hypershell-governor-renewal" &&
      aws_cloudwatch_event_rule.governor_renewal.name == "hypershell-governor-renewal"
    )
    error_message = "Every Governor resource name must default from the hypershell prefix."
  }

  assert {
    condition     = aws_cloudwatch_event_rule.governor_renewal.schedule_expression == "rate(5 minutes)"
    error_message = "Renewal must default to every 5 minutes."
  }

  assert {
    condition = (
      data.aws_secretsmanager_secret.governor_credential[0].name == "hypershell/governor-credential" &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN"] == data.aws_secretsmanager_secret.governor_credential[0].arn &&
      aws_lambda_function.governor.environment[0].variables["HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN"] == data.aws_secretsmanager_secret.governor_credential[0].arn
    )
    error_message = "Without an ARN, the Governor must use the secret found by its fixed documented name."
  }

  assert {
    condition     = aws_lambda_function.governor.environment[0].variables["HYPERSHELL_BACKEND_IDENTITY"] == "aws-aws-us-east-2"
    error_message = "The backend identity must default to the account and region."
  }
}

run "derives_default_governor_names_from_the_prefix" {
  command = plan

  variables {
    discovery_only             = true
    name_prefix                = "acme"
    names                      = {}
    handler_contract           = { api_url = "https://api.example.invalid" }
    governor_credential_secret = {}

    interceptor_artifact = null
    tool_artifact        = null
    durable_execution    = null
    runtime              = null
    run_token_authorizer = null
    tools                = []
  }

  assert {
    condition = (
      aws_lambda_function.governor.function_name == "acme-governor" &&
      aws_lambda_function.governor_renewal.function_name == "acme-governor-renewal" &&
      aws_cloudwatch_event_rule.governor_renewal.name == "acme-governor-renewal" &&
      data.aws_secretsmanager_secret.governor_credential[0].name == "acme/governor-credential"
    )
    error_message = "A prefix must apply to every default Governor name and to the secret name."
  }
}

# An existing install passes its old explicit values: they must come through unchanged, with no lookup.
run "keeps_explicit_governor_values_exactly" {
  command = plan

  assert {
    condition = (
      aws_lambda_function.governor.function_name == var.names.governor_function &&
      aws_iam_role.execution["governor"].name == var.names.governor_role &&
      aws_cloudwatch_log_group.governor.name == var.names.governor_log_group &&
      aws_lambda_function.governor_renewal.function_name == var.names.governor_renewal_function &&
      aws_iam_role.execution["governor_renewal"].name == var.names.governor_renewal_role &&
      aws_iam_role_policy.execution["governor_renewal"].name == var.names.governor_renewal_policy &&
      aws_cloudwatch_log_group.governor_renewal.name == var.names.governor_renewal_log_group &&
      aws_cloudwatch_event_rule.governor_renewal.name == var.names.governor_renewal_schedule &&
      aws_cloudwatch_event_rule.governor_renewal.schedule_expression == "rate(${var.governor_renewal_interval_minutes} minutes)" &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_GOVERNOR_CREDENTIAL_SECRET_ARN"] == var.governor_credential_secret.secret_arn
    )
    error_message = "Explicit names, interval and secret ARN must be used exactly as given."
  }

  assert {
    condition     = length(data.aws_secretsmanager_secret.governor_credential) == 0
    error_message = "An explicit secret ARN must not trigger a lookup by name."
  }
}

run "refuses_an_invalid_name_prefix" {
  command = plan

  variables {
    name_prefix = "Not_A-Prefix!"
  }

  expect_failures = [var.name_prefix]
}

# One apply: a discovery-only install registers during apply, once, with the register function it creates.
run "discovery_only_registers_once_during_apply" {
  command = plan

  variables {
    discovery_only    = true
    governor_artifact = null
    governor_package = {
      version = "v0.1.1"
      sha256  = "be3649e9420f05ab7383b5f9ac1cb1a11a9da27276f8a8de3f1bdd104744b365"
    }

    interceptor_artifact = null
    tool_artifact        = null
    durable_execution    = null
    runtime              = null
    run_token_authorizer = null
    tools                = []
  }

  assert {
    condition = (
      length(aws_lambda_invocation.governor_registration) == 1 &&
      aws_lambda_invocation.governor_registration[0].function_name == aws_lambda_function.governor.function_name &&
      aws_lambda_invocation.governor_registration[0].lifecycle_scope == "CREATE_ONLY" &&
      aws_lambda_invocation.governor_registration[0].input == jsonencode({})
    )
    error_message = "A discovery-only install must invoke its register function exactly once, when first applied."
  }

  assert {
    condition     = output.backend_id == "example-backend"
    error_message = "The install must output the backend ID registration returned."
  }
}

run "full_profile_does_not_register_during_apply" {
  command = plan

  assert {
    condition     = length(aws_lambda_invocation.governor_registration) == 0 && output.backend_id == null
    error_message = "The full profile has no one-time registration step."
  }
}

# Registration runs on every first apply, including an install that already registered; only packages
# whose registration is safe to repeat may be used, and that is refused at plan time, not mid-apply.
run "refuses_a_package_older_than_repeatable_registration" {
  command = plan

  variables {
    discovery_only    = true
    governor_artifact = null
    governor_package = {
      version = "v0.1.0"
      sha256  = "c15c46e64e2afc7362d3aa99137705820e98b7e9c0ca3a16f89634fbc903c796"
    }
  }

  expect_failures = [var.governor_package]
}

run "accepts_later_package_versions" {
  command = plan

  variables {
    discovery_only    = true
    governor_artifact = null
    governor_package = {
      version = "v0.10.0"
      sha256  = "be3649e9420f05ab7383b5f9ac1cb1a11a9da27276f8a8de3f1bdd104744b365"
    }

    interceptor_artifact = null
    tool_artifact        = null
    durable_execution    = null
    runtime              = null
    run_token_authorizer = null
    tools                = []
  }

  assert {
    condition     = length(aws_lambda_invocation.governor_registration) == 1
    error_message = "A later package version must be accepted."
  }
}

run "leaves_the_provisioner_on_lambdas_own_network_by_default" {
  command = plan

  assert {
    condition = (
      length(aws_lambda_function.connection_provisioner[0].vpc_config) == 0 &&
      length(aws_vpc_endpoint.connection_provisioner) == 0 &&
      length(aws_security_group.connection_provisioner) == 0 &&
      length(aws_security_group.connection_provisioner_endpoints) == 0 &&
      length(data.aws_subnet.connection_provisioner) == 0 &&
      length(jsondecode(aws_iam_role_policy.execution["connection_provisioner"].policy).Statement) == 11 &&
      !strcontains(aws_iam_role_policy.execution["connection_provisioner"].policy, "ec2:") &&
      output.connection_provisioner.network == "open" &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_CONNECTION_PROVISIONER_NETWORK"] == "open"
    )
    error_message = "Without connection_provisioner_network the provisioner must stay as it is: no network attachment, no endpoint, no security group, no network permission."
  }
}

run "puts_the_provisioner_in_subnets_that_reach_only_its_endpoints" {
  command = plan

  variables {
    connection_provisioner_network = {
      subnet_ids = ["subnet-0example0a", "subnet-0example0b"]
    }
  }

  # The function: attached to the given subnets with the module's own group, and otherwise exactly as without
  # the option. None of its other arguments changes, so turning the option on or off updates it in place.
  assert {
    condition = (
      aws_lambda_function.connection_provisioner[0].vpc_config[0].subnet_ids == toset(["subnet-0example0a", "subnet-0example0b"]) &&
      aws_lambda_function.connection_provisioner[0].vpc_config[0].security_group_ids == toset(["sg-0example0function"]) &&
      aws_lambda_function.connection_provisioner[0].function_name == "${var.name_prefix}-connection-provisioner" &&
      aws_lambda_function.connection_provisioner[0].role == aws_iam_role.execution["connection_provisioner"].arn &&
      aws_lambda_function.connection_provisioner[0].filename == var.governor_artifact.filename &&
      aws_lambda_function.connection_provisioner[0].handler == var.governor_artifact.handler &&
      aws_lambda_function.connection_provisioner[0].runtime == var.governor_artifact.runtime &&
      aws_lambda_function.connection_provisioner[0].memory_size == 256 &&
      aws_lambda_function.connection_provisioner[0].timeout == 30 &&
      toset(keys(aws_lambda_function.connection_provisioner[0].environment[0].variables)) == toset([
        "HYPERSHELL_CONNECTION_ENCRYPTION_KEYS",
        "HYPERSHELL_CONNECTION_GATEWAY_ID",
        "HYPERSHELL_CONNECTION_NAME_PREFIX",
        "HYPERSHELL_CONNECTION_RECIPES",
        "HYPERSHELL_GOVERNOR_MODE",
      ])
    )
    error_message = "The restricted network must attach the provisioner to the given subnets and change nothing else about the function."
  }

  # The role and log group stay the same as without the option, except for the statement Lambda needs to
  # attach a function to a VPC. The key keeps its shape and adds the VPC boundary to its policy.
  assert {
    condition = (
      aws_iam_role.execution["connection_provisioner"].name == "${var.name_prefix}-connection-provisioner" &&
      aws_cloudwatch_log_group.connection_provisioner[0].name == "/aws/lambda/${var.name_prefix}-connection-provisioner" &&
      aws_kms_key.connection[0].customer_master_key_spec == "RSA_4096" &&
      [for statement in jsondecode(aws_kms_key.connection[0].policy).Statement : statement.Effect] == ["Allow", "Deny", "Deny", "Deny", "Deny"] &&
      slice(jsondecode(aws_iam_role_policy.execution["connection_provisioner"].policy).Statement, 0, 2) == [
        {
          Effect   = "Allow"
          Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
          Resource = ["${aws_cloudwatch_log_group.connection_provisioner[0].arn}:*"]
        },
        {
          Effect    = "Allow"
          Action    = ["kms:Decrypt"]
          Resource  = [aws_kms_key.connection[0].arn]
          Condition = { StringEquals = { "kms:EncryptionAlgorithm" = "RSAES_OAEP_SHA_256" } }
        },
      ] &&
      jsondecode(aws_iam_role_policy.execution["connection_provisioner"].policy).Statement[11] == {
        Effect = "Allow"
        Action = [
          "ec2:AssignPrivateIpAddresses",
          "ec2:CreateNetworkInterface",
          "ec2:DeleteNetworkInterface",
          "ec2:DescribeNetworkInterfaces",
          "ec2:DescribeSubnets",
          "ec2:UnassignPrivateIpAddresses",
        ]
        Resource = ["*"]
      } &&
      length(jsondecode(aws_iam_role_policy.execution["connection_provisioner"].policy).Statement) == 12
    )
    error_message = "The option may add only the network-interface statement to the provisioner's role and the VPC boundary to the key policy; it must leave the role, key shape and log group unchanged."
  }

  # Three endpoints, in the given subnets, behind their own group, each admitting the provisioner's role only.
  assert {
    condition = (
      toset(keys(aws_vpc_endpoint.connection_provisioner)) == toset(["kms", "bedrock-agentcore-control", "secretsmanager"]) &&
      alltrue([
        for service, endpoint in aws_vpc_endpoint.connection_provisioner :
        endpoint.service_name == "com.amazonaws.${var.aws_region}.${service}" &&
        endpoint.vpc_endpoint_type == "Interface" &&
        endpoint.private_dns_enabled == true &&
        endpoint.vpc_id == "vpc-0example0provisioner" &&
        endpoint.subnet_ids == toset(["subnet-0example0a", "subnet-0example0b"]) &&
        endpoint.security_group_ids == toset(["sg-0example0endpoints"]) &&
        jsondecode(endpoint.policy).Statement == [{
          Effect    = "Allow"
          Principal = "*"
          Action    = "*"
          Resource  = "*"
          Condition = { ArnEquals = { "aws:PrincipalArn" = aws_iam_role.execution["connection_provisioner"].arn } }
        }]
      ])
    )
    error_message = "The provisioner must get one interface endpoint each for KMS, the AgentCore control API and Secrets Manager, with a policy that admits only its own role. It gets none for logs."
  }

  # The function may open HTTPS connections to those endpoints and nothing else; the endpoints take HTTPS from
  # the function and nothing else.
  assert {
    condition = (
      length(aws_vpc_security_group_egress_rule.connection_provisioner_to_endpoints) == 1 &&
      aws_vpc_security_group_egress_rule.connection_provisioner_to_endpoints[0].security_group_id == "sg-0example0function" &&
      aws_vpc_security_group_egress_rule.connection_provisioner_to_endpoints[0].referenced_security_group_id == "sg-0example0endpoints" &&
      aws_vpc_security_group_egress_rule.connection_provisioner_to_endpoints[0].ip_protocol == "tcp" &&
      aws_vpc_security_group_egress_rule.connection_provisioner_to_endpoints[0].from_port == 443 &&
      aws_vpc_security_group_egress_rule.connection_provisioner_to_endpoints[0].to_port == 443 &&
      aws_vpc_security_group_egress_rule.connection_provisioner_to_endpoints[0].cidr_ipv4 == null &&
      aws_vpc_security_group_egress_rule.connection_provisioner_to_endpoints[0].cidr_ipv6 == null &&
      length(aws_vpc_security_group_egress_rule.connection_provisioner_to_existing_endpoint) == 0 &&
      keys(aws_vpc_security_group_ingress_rule.connection_provisioner_endpoints) == ["own"] &&
      aws_vpc_security_group_ingress_rule.connection_provisioner_endpoints["own"].security_group_id == "sg-0example0endpoints" &&
      aws_vpc_security_group_ingress_rule.connection_provisioner_endpoints["own"].referenced_security_group_id == "sg-0example0function" &&
      aws_vpc_security_group_ingress_rule.connection_provisioner_endpoints["own"].from_port == 443 &&
      aws_vpc_security_group_ingress_rule.connection_provisioner_endpoints["own"].cidr_ipv4 == null &&
      length(aws_vpc_security_group_ingress_rule.connection_provisioner_existing_endpoint) == 0 &&
      length(aws_security_group.connection_provisioner[0].egress) == 0 &&
      length(aws_security_group.connection_provisioner[0].ingress) == 0 &&
      output.connection_provisioner.network == "endpoints-only" &&
      output.connection_provisioner.dns_firewall == false &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_CONNECTION_PROVISIONER_NETWORK"] == "no-route"
    )
    error_message = "The provisioner's security group must allow HTTPS to its endpoints only, with no rule to any address range, and the endpoints HTTPS from the provisioner only."
  }

  # AWS refuses a security group or rule description with any other character (an apostrophe, for one), and
  # only at apply time. The existing-endpoint rules are checked in their own run below.
  assert {
    condition = alltrue([
      for description in [
        aws_security_group.connection_provisioner[0].description,
        aws_security_group.connection_provisioner_endpoints[0].description,
        aws_vpc_security_group_egress_rule.connection_provisioner_to_endpoints[0].description,
        aws_vpc_security_group_ingress_rule.connection_provisioner_endpoints["own"].description,
      ] : can(regex("^[a-zA-Z0-9. _\\-:/()#,@\\[\\]+=&;{}!$*]{1,255}$", description))
    ])
    error_message = "Every security group and rule description must use only the characters AWS allows: letters, digits, spaces and . _ - : / ( ) # , @ [ ] + = & ; { } ! $ *"
  }

  # Nothing else in the install depends on the option: the other functions stay off any VPC.
  assert {
    condition = alltrue([
      for function in [aws_lambda_function.governor, aws_lambda_function.governor_renewal, aws_lambda_function.interceptor[0], aws_lambda_function.admission[0]] :
      length(function.vpc_config) == 0
    ])
    error_message = "Only the connection provisioner is attached to the restricted network."
  }
}

run "admits_the_provisioner_to_endpoints_the_vpc_already_has" {
  command = plan

  variables {
    connection_provisioner_network = {
      subnet_ids         = ["subnet-0example0a"]
      existing_endpoints = { kms = "sg-0existing0kms", logs = "sg-0existing0logs" }
    }
  }

  assert {
    condition = (
      toset(keys(aws_vpc_endpoint.connection_provisioner)) == toset(["bedrock-agentcore-control", "secretsmanager"]) &&
      toset(keys(aws_vpc_security_group_ingress_rule.connection_provisioner_existing_endpoint)) == toset(["kms/own", "logs/own"]) &&
      aws_vpc_security_group_ingress_rule.connection_provisioner_existing_endpoint["kms/own"].security_group_id == "sg-0existing0kms" &&
      aws_vpc_security_group_ingress_rule.connection_provisioner_existing_endpoint["kms/own"].referenced_security_group_id == "sg-0example0function" &&
      aws_vpc_security_group_ingress_rule.connection_provisioner_existing_endpoint["logs/own"].security_group_id == "sg-0existing0logs" &&
      toset(keys(aws_vpc_security_group_egress_rule.connection_provisioner_to_existing_endpoint)) == toset(["kms", "logs"]) &&
      aws_vpc_security_group_egress_rule.connection_provisioner_to_existing_endpoint["kms"].referenced_security_group_id == "sg-0existing0kms" &&
      aws_vpc_security_group_egress_rule.connection_provisioner_to_existing_endpoint["kms"].cidr_ipv4 == null
    )
    error_message = "For a service the VPC already has an endpoint for, the module must create no second endpoint and only admit the provisioner to that endpoint's security group."
  }

  assert {
    condition = alltrue([
      for description in concat(
        [for rule in aws_vpc_security_group_egress_rule.connection_provisioner_to_existing_endpoint : rule.description],
        [for rule in aws_vpc_security_group_ingress_rule.connection_provisioner_existing_endpoint : rule.description],
      ) : can(regex("^[a-zA-Z0-9. _\\-:/()#,@\\[\\]+=&;{}!$*]{1,255}$", description))
    ])
    error_message = "Every rule description must use only the characters AWS allows."
  }
}

run "attaches_the_operators_own_security_groups_when_given" {
  command = plan

  variables {
    connection_provisioner_network = {
      subnet_ids         = ["subnet-0example0a"]
      security_group_ids = ["sg-0operators0own"]
    }
  }

  assert {
    condition = (
      length(aws_security_group.connection_provisioner) == 0 &&
      length(aws_vpc_security_group_egress_rule.connection_provisioner_to_endpoints) == 0 &&
      aws_lambda_function.connection_provisioner[0].vpc_config[0].security_group_ids == toset(["sg-0operators0own"]) &&
      keys(aws_vpc_security_group_ingress_rule.connection_provisioner_endpoints) == ["sg-0operators0own"] &&
      aws_vpc_security_group_ingress_rule.connection_provisioner_endpoints["sg-0operators0own"].referenced_security_group_id == "sg-0operators0own" &&
      # The module restricts nothing here, and says so instead of claiming a restriction it did not make.
      output.connection_provisioner.network == "operator-managed" &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_CONNECTION_PROVISIONER_NETWORK"] == "no-route"
    )
    error_message = "With the operator's own security groups the module must create none for the function, write no rule on theirs, admit them to its endpoints, and report the network as operator-managed."
  }
}

run "refuses_to_plan_when_a_restricted_network_is_required_and_none_is_given" {
  command = plan

  variables {
    require_restricted_provisioner_network = true
  }

  expect_failures = [aws_lambda_function.connection_provisioner]
}

run "plans_when_a_restricted_network_is_required_and_given" {
  command = plan

  variables {
    require_restricted_provisioner_network = true
    connection_provisioner_network = {
      subnet_ids = ["subnet-0example0a"]
    }
  }

  assert {
    condition     = output.connection_provisioner.network == "endpoints-only"
    error_message = "With the requirement set and subnets given, the plan must go through."
  }
}

run "refuses_a_provisioner_network_without_subnets_or_with_an_unknown_service" {
  command = plan

  variables {
    connection_provisioner_network = {
      subnet_ids         = []
      existing_endpoints = { sts = "sg-0example" }
    }
  }

  expect_failures = [var.connection_provisioner_network]
}

run "creates_no_provisioner_network_for_discovery_only" {
  command = plan

  variables {
    discovery_only = true
    handler_contract = {
      backend_identity = "example-backend-identity"
      api_url          = "https://api.example.invalid"
    }
    interceptor_artifact = null
    tool_artifact        = null
    durable_execution    = null
    runtime              = null
    connection_provisioner_network = {
      subnet_ids = ["subnet-0example0a"]
    }
    require_restricted_provisioner_network = true
  }

  assert {
    condition = (
      length(aws_vpc_endpoint.connection_provisioner) == 0 &&
      length(aws_security_group.connection_provisioner) == 0 &&
      length(data.aws_subnet.connection_provisioner) == 0 &&
      output.connection_provisioner == null
    )
    error_message = "A discovery-only install has no provisioner, so the network option and its requirement do nothing there."
  }
}

run "gives_backend_owned_authorization_one_exact_workload_vault_access_and_refusal_cleanup" {
  command = plan

  variables {
    connection_authorization = {
      return_url = "https://portal.example.test/connections/result"
    }
  }

  assert {
    condition = (
      aws_bedrockagentcore_workload_identity.connection_authorization[0].name == "hypershell-connection-authorization" &&
      aws_bedrockagentcore_workload_identity.connection_authorization[0].allowed_resource_oauth2_return_urls == toset(["https://portal.example.test/connections/result"]) &&
      aws_bedrockagentcore_workload_identity.connection_authorization[0].tags == var.tags
    )
    error_message = "Delegated authorization must have one install-owned workload identity with only the fixed result URL."
  }

  assert {
    condition = (
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_CONNECTION_AUTHORIZATION_WORKLOAD"] == "hypershell-connection-authorization" &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_CONNECTION_AUTHORIZATION_RETURN_URL"] == "https://portal.example.test/connections/result" &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_CONNECTION_NAME_PREFIX"] == "hypershell"
    )
    error_message = "Renewal must receive the workload name, fixed result URL and install prefix needed for owned-provider cleanup."
  }

  assert {
    condition = (
      slice(jsondecode(aws_iam_role_policy.execution["governor_renewal"].policy).Statement, 6, 9) == [
        {
          Effect = "Allow"
          Action = ["bedrock-agentcore:GetWorkloadAccessTokenForUserId"]
          Resource = [
            "arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:workload-identity-directory/default",
            "arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:workload-identity-directory/default/workload-identity/hypershell-connection-authorization",
          ]
        },
        {
          Effect = "Allow"
          Action = ["bedrock-agentcore:GetResourceOauth2Token", "bedrock-agentcore:CompleteResourceTokenAuth"]
          Resource = [
            "arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:token-vault/default",
            "arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:token-vault/default/oauth2credentialprovider/${var.name_prefix}-connection-*",
            "arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:workload-identity-directory/default",
            "arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:workload-identity-directory/default/workload-identity/hypershell-connection-authorization",
          ]
        },
        {
          Effect = "Allow"
          Action = [
            "bedrock-agentcore:GetOauth2CredentialProvider",
            "bedrock-agentcore:ListTagsForResource",
            "bedrock-agentcore:DeleteOauth2CredentialProvider",
          ]
          Resource = [
            "arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:token-vault/default",
            "arn:aws:bedrock-agentcore:${var.aws_region}:${data.aws_caller_identity.current.account_id}:token-vault/default/oauth2credentialprovider/${var.name_prefix}-connection-*",
          ]
        },
      ] &&
      toset(flatten([
        for statement in slice(jsondecode(aws_iam_role_policy.execution["governor_renewal"].policy).Statement, 6, 9) : statement.Action
        ])) == toset([
        "bedrock-agentcore:GetWorkloadAccessTokenForUserId",
        "bedrock-agentcore:GetResourceOauth2Token",
        "bedrock-agentcore:CompleteResourceTokenAuth",
        "bedrock-agentcore:GetOauth2CredentialProvider",
        "bedrock-agentcore:ListTagsForResource",
        "bedrock-agentcore:DeleteOauth2CredentialProvider",
      ])
    )
    error_message = "Renewal delegated authorization must have exactly its three vault calls and three provider-cleanup calls on the install provider and workload resources."
  }
}

run "refuses_an_unsafe_connection_authorization_return_url" {
  command = plan

  variables {
    connection_authorization = {
      return_url = "https://user@portal.example.test/connections/result?session=visible"
    }
  }

  expect_failures = [var.connection_authorization]
}
