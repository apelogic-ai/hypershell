mock_provider "aws" {
  override_during = plan

  override_data {
    target = data.aws_partition.current
    values = {
      partition = "aws"
    }
  }

  override_data {
    target = data.aws_subnet.connection_provisioner
    values = {
      vpc_id = "vpc-0example0provisioner"
    }
  }

  override_data {
    target = data.aws_caller_identity.current
    values = {
      account_id = "111122223333"
      arn        = "arn:aws:iam::111122223333:role/example-provisioner"
      user_id    = "example-provisioner"
    }
  }

  override_data {
    target = data.aws_iam_session_context.current
    values = {
      issuer_arn  = "arn:aws:iam::111122223333:role/example-provisioner"
      issuer_id   = "example-provisioner"
      issuer_name = "example-provisioner"
    }
  }

  override_data {
    target = data.aws_kms_public_key.run_token
    values = {
      customer_master_key_spec = "ECC_NIST_P256"
      key_usage                = "SIGN_VERIFY"
      public_key_pem           = "fixture-public-key"
      signing_algorithms       = ["ECDSA_SHA_256"]
    }
  }

  override_resource {
    target = aws_route53_resolver_firewall_domain_list.runtime_allowed
    values = {
      id = "rslvr-fdl-allowed"
    }
  }

  override_resource {
    target = aws_route53_resolver_firewall_domain_list.runtime_blocked
    values = {
      id = "rslvr-fdl-blocked"
    }
  }

  override_resource {
    target = aws_route53_resolver_firewall_rule_group.runtime
    values = {
      id = "rslvr-frg-example"
    }
  }

  override_resource {
    target = aws_wafv2_ip_set.entry
    values = {
      arn = "arn:aws:wafv2:us-east-2:111122223333:regional/ipset/example/11111111-1111-1111-1111-111111111111"
    }
  }

  override_resource {
    target = aws_wafv2_web_acl.entry
    values = {
      arn = "arn:aws:wafv2:us-east-2:111122223333:regional/webacl/example/22222222-2222-2222-2222-222222222222"
    }
  }

  override_resource {
    target = aws_bedrockagentcore_gateway.entry
    values = {
      gateway_arn = "arn:aws:bedrock-agentcore:us-east-2:111122223333:gateway/example-entry"
      gateway_id  = "example-entry"
    }
  }
}

mock_provider "external" {
  override_during = plan

  override_data {
    target = data.external.run_token_jwk
    values = {
      result = {
        x = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
        y = "ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8"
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
    interceptor_alias          = "live"
    interceptor_role           = "example-interceptor-role"
    interceptor_policy         = "example-interceptor-policy"
    interceptor_updater_role   = "example-interceptor-updater-role"
    interceptor_updater_policy = "example-interceptor-updater-policy"
    interceptor_log_group      = "/aws/lambda/example-interceptor"
    admission_function         = "example-admission"
    admission_alias            = "live"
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
    code_signing_config_arn = "arn:aws:lambda:us-east-2:111122223333:code-signing-config:csc-example"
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
    ecr_repository_arn = "arn:aws:ecr:us-east-2:111122223333:repository/runtime"
    model_arns         = []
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
    secret_arn  = "arn:aws:secretsmanager:us-east-2:111122223333:secret:example-governor"
    kms_key_arn = "arn:aws:kms:us-east-2:111122223333:key/example"
  }

  run_token_authorizer = {
    runtime_audience      = "runtime-audience"
    tool_gateway_audience = "tool-gateway-audience"
  }

  run_token_lifetime = {
    valid_for_seconds = 300
    longest_call      = 120
  }

  tools = [{
    name        = "example_tool"
    description = "Generic fixture tool."
    input_properties = [{
      name        = "value"
      type        = "string"
      description = "Generic fixture input."
      required    = false
    }]
  }]

  private_network = {
    vpc_id                     = "vpc-0123456789abcdef0"
    subnet_ids                 = ["subnet-0123456789abcdef0", "subnet-0123456789abcdef1"]
    runtime_security_group_ids = ["sg-0123456789abcdef0"]
    endpoint_security_group_ids = [
      "sg-0123456789abcdef1",
    ]
    route_table_ids        = ["rtb-0123456789abcdef0", "rtb-0123456789abcdef1"]
    provisioning_role_name = "example-provisioner"
    allowed_dns_domains    = ["updates.example.invalid"]
    entry_ipv4_cidrs       = ["192.0.2.0/24"]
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
}

run "keeps_the_agent_runtime_on_the_declared_private_network" {
  command = plan

  assert {
    condition = (
      aws_bedrockagentcore_agent_runtime.agent[0].network_configuration[0].network_mode == "VPC" &&
      toset(aws_bedrockagentcore_agent_runtime.agent[0].network_configuration[0].network_mode_config[0].subnets) == var.private_network.subnet_ids &&
      toset(aws_bedrockagentcore_agent_runtime.agent[0].network_configuration[0].network_mode_config[0].security_groups) == var.private_network.runtime_security_group_ids
    )
    error_message = "The agent Runtime must always use exactly the declared private subnets and security groups."
  }

  assert {
    condition     = length(regexall("network_mode\\s*=\\s*\"PUBLIC\"", join("\n", [for tf_file in fileset(path.module, "*.tf") : file("${path.module}/${tf_file}")]))) == 0
    error_message = "The active module must not contain a public Runtime network path."
  }
}

run "denies_public_and_unapproved_runtime_networks" {
  command = plan

  assert {
    condition = (
      aws_iam_role_policy.runtime_network_boundary[0].role == var.private_network.provisioning_role_name &&
      one([
        for statement in jsondecode(aws_iam_role_policy.runtime_network_boundary[0].policy).Statement : statement
        if statement.Effect == "Deny" &&
        toset(statement.Action) == toset(["bedrock-agentcore:CreateAgentRuntime", "bedrock-agentcore:UpdateAgentRuntime"]) &&
        statement.Resource == "*" &&
        try(statement.Condition.Null["bedrock-agentcore:subnets"] == "true", false)
      ]) != null &&
      one([
        for statement in jsondecode(aws_iam_role_policy.runtime_network_boundary[0].policy).Statement : statement
        if statement.Effect == "Deny" &&
        toset(statement.Action) == toset(["bedrock-agentcore:CreateAgentRuntime", "bedrock-agentcore:UpdateAgentRuntime"]) &&
        statement.Resource == "*" &&
        try(toset(statement.Condition["ForAnyValue:StringNotEquals"]["bedrock-agentcore:subnets"]) == var.private_network.subnet_ids, false)
      ]) != null
    )
    error_message = "The provisioning role must deny missing or unapproved Runtime subnets."
  }
}

run "allows_only_required_and_declared_dns_domains_in_the_runtime_vpc" {
  command = plan

  assert {
    condition = (
      aws_lambda_invocation.private_network_check[0].function_name == aws_lambda_function.governor_renewal.function_name &&
      jsondecode(aws_lambda_invocation.private_network_check[0].input) == {
        operation = "validatePrivateNetwork"
      } &&
      aws_lambda_invocation.private_network_check[0].lifecycle_scope == "CREATE_ONLY" &&
      toset(keys(aws_lambda_invocation.private_network_check[0].triggers)) == toset(["governed_runtime_arns", "vpc_id"]) &&
      aws_lambda_invocation.private_network_check[0].triggers.vpc_id == local.private_network.vpc_id &&
      # Names carry one trailing dot, the form the service stores, so a later plan shows no change.
      toset(aws_route53_resolver_firewall_domain_list.runtime_allowed[0].domains) == toset([
        "updates.example.invalid.",
        "api.ecr.${var.aws_region}.amazonaws.com.",
        "*.dkr.ecr.${var.aws_region}.amazonaws.com.",
        "s3.${var.aws_region}.amazonaws.com.",
        "*.s3.${var.aws_region}.amazonaws.com.",
        "*.gateway.bedrock-agentcore.${var.aws_region}.amazonaws.com.",
        "logs.${var.aws_region}.amazonaws.com.",
      ]) &&
      !contains(aws_route53_resolver_firewall_domain_list.runtime_allowed[0].domains, "undeclared.example.invalid.") &&
      aws_route53_resolver_firewall_rule.runtime_allowed[0].action == "ALLOW" &&
      aws_route53_resolver_firewall_rule.runtime_allowed[0].firewall_domain_redirection_action == "TRUST_REDIRECTION_DOMAIN" &&
      aws_route53_resolver_firewall_rule.runtime_allowed[0].priority < aws_route53_resolver_firewall_rule.runtime_blocked[0].priority &&
      aws_route53_resolver_firewall_rule.runtime_allowed[0].firewall_domain_list_id == aws_route53_resolver_firewall_domain_list.runtime_allowed[0].id &&
      toset(aws_route53_resolver_firewall_domain_list.runtime_blocked[0].domains) == toset(["*."]) &&
      aws_route53_resolver_firewall_rule.runtime_blocked[0].action == "BLOCK" &&
      aws_route53_resolver_firewall_rule.runtime_blocked[0].block_response == "NXDOMAIN" &&
      aws_route53_resolver_firewall_rule.runtime_blocked[0].firewall_domain_list_id == aws_route53_resolver_firewall_domain_list.runtime_blocked[0].id &&
      aws_route53_resolver_firewall_rule_group_association.runtime[0].vpc_id == var.private_network.vpc_id &&
      aws_route53_resolver_firewall_rule_group_association.runtime[0].priority == 101 &&
      aws_route53_resolver_firewall_rule_group_association.runtime[0].mutation_protection == "ENABLED"
    )
    error_message = "The Runtime VPC must allow only required and declared domains before blocking every other query."
  }

  assert {
    condition = length(regexall(
      "resource\\s+\"aws_route53_resolver_firewall_rule_group_association\"\\s+\"runtime\"\\s+\\{.*depends_on\\s*=\\s*\\[[^]]*aws_lambda_invocation\\.private_network_check",
      replace(file("${path.module}/network.tf"), "\n", " ")
    )) == 1
    error_message = "The DNS firewall association must wait for the private-network Runtime check."
  }

  assert {
    condition = length(regexall(
      "resource\\s+\"aws_lambda_invocation\"\\s+\"private_network_check\"\\s+\\{.*depends_on\\s*=\\s*\\[[^]]*time_sleep\\.renewal_iam_propagation",
      replace(file("${path.module}/network.tf"), "\n", " ")
    )) == 1
    error_message = "The private-network check invokes the renewal role right after its policies change, so it must wait for IAM propagation."
  }
}

run "reruns_private_network_check_when_protected_inputs_change" {
  command = plan

  variables {
    private_network = merge(var.private_network, {
      vpc_id = "vpc-11111111111111111"
    })
    runtime = null
    governed_runtimes = [{
      arn           = "arn:aws:bedrock-agentcore:us-east-2:111122223333:runtime/existing"
      endpoint_name = "DEFAULT"
    }]
  }

  assert {
    condition = (
      aws_lambda_invocation.private_network_check[0].triggers.vpc_id == "vpc-11111111111111111" &&
      toset(jsondecode(aws_lambda_invocation.private_network_check[0].triggers.governed_runtime_arns)) == toset([
        "arn:aws:bedrock-agentcore:us-east-2:111122223333:runtime/existing",
      ])
    )
    error_message = "Changing the governed VPC or Runtime set must replace and rerun the private-network check."
  }
}

run "closes_the_entry_gateway_by_source_address" {
  command = plan

  assert {
    condition = (
      aws_wafv2_ip_set.entry[0].ip_address_version == "IPV4" &&
      aws_wafv2_ip_set.entry[0].addresses == var.private_network.entry_ipv4_cidrs &&
      length(aws_wafv2_web_acl.entry[0].default_action[0].block) == 1 &&
      one([
        for rule in aws_wafv2_web_acl.entry[0].rule : rule
        if rule.name == var.private_network.names.entry_allow_rule &&
        length(rule.action[0].allow) == 1 &&
        rule.statement[0].ip_set_reference_statement[0].arn == aws_wafv2_ip_set.entry[0].arn
      ]) != null &&
      aws_wafv2_web_acl_association.entry[0].resource_arn == aws_bedrockagentcore_gateway.entry[0].gateway_arn &&
      aws_wafv2_web_acl_association.entry[0].web_acl_arn == aws_wafv2_web_acl.entry[0].arn
    )
    error_message = "The entry Gateway must default-block and allow only the declared IPv4 source set."
  }
}

run "creates_only_the_private_gateway_path" {
  command = plan

  assert {
    condition = (
      toset([for endpoint in aws_vpc_endpoint.runtime_interface : endpoint.service_name]) == toset([
        "com.amazonaws.${var.aws_region}.bedrock-agentcore.gateway",
      ]) &&
      alltrue([
        for endpoint in aws_vpc_endpoint.runtime_interface :
        endpoint.vpc_endpoint_type == "Interface" &&
        endpoint.vpc_id == var.private_network.vpc_id &&
        toset(endpoint.subnet_ids) == var.private_network.subnet_ids &&
        toset(endpoint.security_group_ids) == var.private_network.endpoint_security_group_ids &&
        endpoint.private_dns_enabled
      ]) &&
      length(regexall("resource\\s+\"aws_vpc_endpoint\"\\s+\"runtime_s3\"", file("${path.module}/network.tf"))) == 0
    )
    error_message = "The backend must create only the private Gateway endpoint path."
  }
}

run "uses_an_existing_private_gateway_path" {
  command = plan

  variables {
    private_network = merge(var.private_network, {
      endpoint_security_group_ids = []
      gateway_path = {
        mode = "existing"
      }
    })
  }

  assert {
    condition = (
      length(aws_vpc_endpoint.runtime_interface) == 0 &&
      length(regexall("resource\\s+\"aws_vpc_endpoint\"\\s+\"runtime_s3\"", file("${path.module}/network.tf"))) == 0
    )
    error_message = "Existing Gateway-path mode must not create overlapping VPC endpoints."
  }
}

run "allows_discovery_only_without_private_network_inputs" {
  command = plan

  variables {
    discovery_only  = true
    private_network = null
  }

  assert {
    condition = (
      length(aws_bedrockagentcore_agent_runtime.agent) == 0 &&
      length(aws_iam_role_policy.runtime_network_boundary) == 0 &&
      length(aws_route53_resolver_firewall_rule_group.runtime) == 0 &&
      length(aws_lambda_invocation.private_network_check) == 0 &&
      length(aws_wafv2_web_acl.entry) == 0 &&
      length(aws_vpc_endpoint.runtime_interface) == 0
    )
    error_message = "Discovery-only installation must not require or create Runtime network resources."
  }
}

run "refuses_full_profile_without_private_network_inputs" {
  command = plan

  variables {
    private_network = null
  }

  expect_failures = [aws_bedrockagentcore_agent_runtime.agent]
}

run "refuses_empty_vpc_id" {
  command = plan

  variables {
    private_network = {
      vpc_id                      = ""
      subnet_ids                  = ["subnet-0123456789abcdef0"]
      runtime_security_group_ids  = ["sg-0123456789abcdef0"]
      endpoint_security_group_ids = ["sg-0123456789abcdef1"]
      route_table_ids             = ["rtb-0123456789abcdef0"]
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
  }

  expect_failures = [var.private_network]
}

run "refuses_empty_subnet_ids" {
  command = plan

  variables {
    private_network = {
      vpc_id                      = "vpc-0123456789abcdef0"
      subnet_ids                  = []
      runtime_security_group_ids  = ["sg-0123456789abcdef0"]
      endpoint_security_group_ids = ["sg-0123456789abcdef1"]
      route_table_ids             = ["rtb-0123456789abcdef0"]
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
  }

  expect_failures = [var.private_network]
}

run "refuses_empty_runtime_security_group_ids" {
  command = plan

  variables {
    private_network = {
      vpc_id                      = "vpc-0123456789abcdef0"
      subnet_ids                  = ["subnet-0123456789abcdef0"]
      runtime_security_group_ids  = []
      endpoint_security_group_ids = ["sg-0123456789abcdef1"]
      route_table_ids             = ["rtb-0123456789abcdef0"]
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
  }

  expect_failures = [var.private_network]
}

run "refuses_empty_endpoint_security_group_ids" {
  command = plan

  variables {
    private_network = {
      vpc_id                      = "vpc-0123456789abcdef0"
      subnet_ids                  = ["subnet-0123456789abcdef0"]
      runtime_security_group_ids  = ["sg-0123456789abcdef0"]
      endpoint_security_group_ids = []
      route_table_ids             = ["rtb-0123456789abcdef0"]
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
  }

  expect_failures = [var.private_network]
}

run "refuses_an_unknown_gateway_path_mode" {
  command = plan

  variables {
    private_network = merge(var.private_network, {
      gateway_path = {
        mode = "unknown"
      }
    })
  }

  expect_failures = [var.private_network]
}

run "refuses_empty_provisioning_role_name" {
  command = plan

  variables {
    private_network = {
      vpc_id                      = "vpc-0123456789abcdef0"
      subnet_ids                  = ["subnet-0123456789abcdef0"]
      runtime_security_group_ids  = ["sg-0123456789abcdef0"]
      endpoint_security_group_ids = ["sg-0123456789abcdef1"]
      route_table_ids             = ["rtb-0123456789abcdef0"]
      provisioning_role_name      = ""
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
  }

  expect_failures = [var.private_network]
}

run "writes_each_allowed_dns_domain_once_with_one_trailing_dot" {
  command = plan

  variables {
    private_network = merge(var.private_network, {
      allowed_dns_domains = ["updates.example.invalid", "updates.example.invalid.", "packages.example.invalid."]
    })
  }

  assert {
    condition = (
      contains(aws_route53_resolver_firewall_domain_list.runtime_allowed[0].domains, "updates.example.invalid.") &&
      contains(aws_route53_resolver_firewall_domain_list.runtime_allowed[0].domains, "packages.example.invalid.") &&
      length(aws_route53_resolver_firewall_domain_list.runtime_allowed[0].domains) == 8 &&
      alltrue([
        for domain in aws_route53_resolver_firewall_domain_list.runtime_allowed[0].domains :
        endswith(domain, ".") && !endswith(domain, "..")
      ])
    )
    error_message = "A domain given with or without a trailing dot must be written once, with exactly one."
  }
}

run "refuses_empty_allowed_dns_domain" {
  command = plan

  variables {
    private_network = {
      vpc_id                      = "vpc-0123456789abcdef0"
      subnet_ids                  = ["subnet-0123456789abcdef0"]
      runtime_security_group_ids  = ["sg-0123456789abcdef0"]
      endpoint_security_group_ids = ["sg-0123456789abcdef1"]
      route_table_ids             = ["rtb-0123456789abcdef0"]
      provisioning_role_name      = "example-provisioner"
      allowed_dns_domains         = [""]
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
  }

  expect_failures = [var.private_network]
}

run "refuses_wildcard_allowed_dns_domain" {
  command = plan

  variables {
    private_network = {
      vpc_id                      = "vpc-0123456789abcdef0"
      subnet_ids                  = ["subnet-0123456789abcdef0"]
      runtime_security_group_ids  = ["sg-0123456789abcdef0"]
      endpoint_security_group_ids = ["sg-0123456789abcdef1"]
      route_table_ids             = ["rtb-0123456789abcdef0"]
      provisioning_role_name      = "example-provisioner"
      allowed_dns_domains         = ["*"]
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
  }

  expect_failures = [var.private_network]
}

run "refuses_provider_wide_allowed_dns_wildcard" {
  command = plan

  variables {
    private_network = {
      vpc_id                      = "vpc-0123456789abcdef0"
      subnet_ids                  = ["subnet-0123456789abcdef0"]
      runtime_security_group_ids  = ["sg-0123456789abcdef0"]
      endpoint_security_group_ids = ["sg-0123456789abcdef1"]
      route_table_ids             = ["rtb-0123456789abcdef0"]
      provisioning_role_name      = "example-provisioner"
      allowed_dns_domains         = ["*.com"]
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
  }

  expect_failures = [var.private_network]
}

run "refuses_regional_allowed_dns_wildcard" {
  command = plan

  variables {
    private_network = {
      vpc_id                      = "vpc-0123456789abcdef0"
      subnet_ids                  = ["subnet-0123456789abcdef0"]
      runtime_security_group_ids  = ["sg-0123456789abcdef0"]
      endpoint_security_group_ids = ["sg-0123456789abcdef1"]
      route_table_ids             = ["rtb-0123456789abcdef0"]
      provisioning_role_name      = "example-provisioner"
      allowed_dns_domains         = ["*.us-east-2.amazonaws.com"]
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
  }

  expect_failures = [var.private_network]
}

run "refuses_mid_label_allowed_dns_wildcard" {
  command = plan

  variables {
    private_network = {
      vpc_id                      = "vpc-0123456789abcdef0"
      subnet_ids                  = ["subnet-0123456789abcdef0"]
      runtime_security_group_ids  = ["sg-0123456789abcdef0"]
      endpoint_security_group_ids = ["sg-0123456789abcdef1"]
      route_table_ids             = ["rtb-0123456789abcdef0"]
      provisioning_role_name      = "example-provisioner"
      allowed_dns_domains         = ["api.*.example.invalid"]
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
  }

  expect_failures = [var.private_network]
}

run "refuses_empty_entry_ipv4_cidrs" {
  command = plan

  variables {
    private_network = {
      vpc_id                      = "vpc-0123456789abcdef0"
      subnet_ids                  = ["subnet-0123456789abcdef0"]
      runtime_security_group_ids  = ["sg-0123456789abcdef0"]
      endpoint_security_group_ids = ["sg-0123456789abcdef1"]
      route_table_ids             = ["rtb-0123456789abcdef0"]
      provisioning_role_name      = "example-provisioner"
      allowed_dns_domains         = ["updates.example.invalid"]
      entry_ipv4_cidrs            = []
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
  }

  expect_failures = [var.private_network]
}

run "refuses_empty_resource_name" {
  command = plan

  variables {
    private_network = {
      vpc_id                      = "vpc-0123456789abcdef0"
      subnet_ids                  = ["subnet-0123456789abcdef0"]
      runtime_security_group_ids  = ["sg-0123456789abcdef0"]
      endpoint_security_group_ids = ["sg-0123456789abcdef1"]
      route_table_ids             = ["rtb-0123456789abcdef0"]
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
        entry_web_acl           = ""
        entry_web_acl_metric    = "example-entry-web-acl"
        entry_allow_rule        = "example-entry-address-allow"
        entry_allow_rule_metric = "example-entry-address-allow"
      }
    }
  }

  expect_failures = [var.private_network]
}

run "allows_the_provisioners_service_names_through_the_dns_firewall" {
  command = plan

  variables {
    connection_provisioner_network = {
      subnet_ids = ["subnet-0example0a"]
    }
  }

  assert {
    condition = alltrue([
      for name in ["kms", "bedrock-agentcore-control", "secretsmanager"] :
      contains(aws_route53_resolver_firewall_domain_list.runtime_allowed[0].domains, "${name}.${var.aws_region}.amazonaws.com.")
    ])
    error_message = "With the DNS firewall on, the names the restricted provisioner resolves must be on its allow list."
  }

  # The firewall counts for the provisioner only when it guards the VPC the provisioner is in.
  assert {
    condition     = output.connection_provisioner.dns_firewall == (var.private_network.vpc_id == "vpc-0example0provisioner")
    error_message = "The output must say whether this module's DNS firewall guards the provisioner's VPC."
  }
}

run "adds_no_provisioner_names_to_the_dns_firewall_without_the_option" {
  command = plan

  assert {
    condition = !anytrue([
      for domain in aws_route53_resolver_firewall_domain_list.runtime_allowed[0].domains :
      startswith(domain, "kms.") || startswith(domain, "secretsmanager.") || startswith(domain, "bedrock-agentcore-control.")
    ])
    error_message = "Without the restricted provisioner network the DNS allow list must not grow."
  }
}

run "says_the_dns_firewall_guards_the_provisioner_when_it_is_in_the_same_vpc" {
  command = plan

  variables {
    connection_provisioner_network = {
      subnet_ids = ["subnet-0example0a"]
    }
  }

  override_data {
    target = data.aws_subnet.connection_provisioner
    values = {
      vpc_id = "vpc-0123456789abcdef0"
    }
  }

  assert {
    condition = (
      var.private_network.vpc_id == "vpc-0123456789abcdef0" &&
      output.connection_provisioner.dns_firewall == true &&
      output.connection_provisioner.network == "endpoints-only" &&
      aws_lambda_function.governor_renewal.environment[0].variables["HYPERSHELL_CONNECTION_PROVISIONER_NETWORK"] == "no-route-with-dns-firewall"
    )
    error_message = "With the provisioner's subnets in the VPC the DNS firewall guards, the output must say so."
  }
}
