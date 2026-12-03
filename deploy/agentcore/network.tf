variable "private_network" {
  description = "Existing private-network coordinates and caller-chosen names for the full Agent Runtime profile."
  type = object({
    vpc_id                      = string
    subnet_ids                  = set(string)
    runtime_security_group_ids  = set(string)
    endpoint_security_group_ids = set(string)
    route_table_ids             = set(string)
    provisioning_role_name      = string
    allowed_dns_domains         = optional(set(string), [])
    entry_ipv4_cidrs            = set(string)
    names = object({
      runtime_boundary_policy = string
      dns_allow_domain_list   = string
      dns_block_domain_list   = string
      dns_rule_group          = string
      dns_allow_rule          = string
      dns_block_rule          = string
      dns_association         = string
      entry_ip_set            = string
      entry_web_acl           = string
      entry_web_acl_metric    = string
      entry_allow_rule        = string
      entry_allow_rule_metric = string
    })
  })
  default  = null
  nullable = true

  validation {
    condition = var.private_network == null || (
      trimspace(var.private_network.vpc_id) != "" &&
      length(var.private_network.subnet_ids) > 0 &&
      length(var.private_network.runtime_security_group_ids) > 0 &&
      length(var.private_network.endpoint_security_group_ids) > 0 &&
      length(var.private_network.route_table_ids) > 0 &&
      trimspace(var.private_network.provisioning_role_name) != "" &&
      alltrue([
        for domain in var.private_network.allowed_dns_domains :
        trimspace(domain) != "" && !strcontains(domain, "*")
      ]) &&
      length(var.private_network.entry_ipv4_cidrs) > 0 &&
      alltrue([for name in values(var.private_network.names) : trimspace(name) != ""])
    )
    error_message = "private_network must include a VPC, non-empty subnet, security-group, route-table, and entry-address sets, a provisioning role, valid extra DNS domains, and every resource name."
  }
}

locals {
  private_network_enabled = !var.discovery_only && var.private_network != null
  private_network = var.private_network == null ? {
    vpc_id                      = ""
    subnet_ids                  = toset([])
    runtime_security_group_ids  = toset([])
    endpoint_security_group_ids = toset([])
    route_table_ids             = toset([])
    provisioning_role_name      = ""
    allowed_dns_domains         = toset([])
    entry_ipv4_cidrs            = toset([])
    names = {
      runtime_boundary_policy = ""
      dns_allow_domain_list   = ""
      dns_block_domain_list   = ""
      dns_rule_group          = ""
      dns_allow_rule          = ""
      dns_block_rule          = ""
      dns_association         = ""
      entry_ip_set            = ""
      entry_web_acl           = ""
      entry_web_acl_metric    = ""
      entry_allow_rule        = ""
      entry_allow_rule_metric = ""
    }
  } : var.private_network

  runtime_interface_endpoint_services = {
    # AgentCore Runtime V2 pulls its container manifest through the ECR API.
    ecr_api = "com.amazonaws.${var.aws_region}.ecr.api"
    # AgentCore Runtime V2 pulls its container image through the ECR Docker endpoint.
    ecr_dkr = "com.amazonaws.${var.aws_region}.ecr.dkr"
    # The agent Runtime calls its configured AgentCore tool Gateway through this endpoint.
    gateway = "com.amazonaws.${var.aws_region}.bedrock-agentcore.gateway"
    # AgentCore publishes Runtime logs through this endpoint.
    logs = "com.amazonaws.${var.aws_region}.logs"
  }

  required_runtime_dns_domains = toset([
    "api.ecr.${var.aws_region}.amazonaws.com",
    "*.dkr.ecr.${var.aws_region}.amazonaws.com",
    "s3.${var.aws_region}.amazonaws.com",
    "*.s3.${var.aws_region}.amazonaws.com",
    "*.gateway.bedrock-agentcore.${var.aws_region}.amazonaws.com",
    "logs.${var.aws_region}.amazonaws.com",
  ])

  allowed_runtime_dns_domains = setunion(
    local.required_runtime_dns_domains,
    local.private_network.allowed_dns_domains,
  )
}

resource "aws_iam_role_policy" "runtime_network_boundary" {
  count = local.private_network_enabled ? 1 : 0

  name = local.private_network.names.runtime_boundary_policy
  role = local.private_network.provisioning_role_name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "RequireRuntimeSubnets"
        Effect   = "Deny"
        Action   = ["bedrock-agentcore:CreateAgentRuntime", "bedrock-agentcore:UpdateAgentRuntime"]
        Resource = "*"
        Condition = {
          Null = {
            "bedrock-agentcore:subnets" = "true"
          }
        }
      },
      {
        Sid      = "DenyUnapprovedRuntimeSubnets"
        Effect   = "Deny"
        Action   = ["bedrock-agentcore:CreateAgentRuntime", "bedrock-agentcore:UpdateAgentRuntime"]
        Resource = "*"
        Condition = {
          "ForAnyValue:StringNotEquals" = {
            "bedrock-agentcore:subnets" = sort(tolist(local.private_network.subnet_ids))
          }
        }
      },
    ]
  })
}

resource "aws_route53_resolver_firewall_domain_list" "runtime_allowed" {
  count = local.private_network_enabled ? 1 : 0

  name    = local.private_network.names.dns_allow_domain_list
  domains = local.allowed_runtime_dns_domains
  tags    = var.tags
}

resource "aws_route53_resolver_firewall_domain_list" "runtime_blocked" {
  count = local.private_network_enabled ? 1 : 0

  name    = local.private_network.names.dns_block_domain_list
  domains = ["*"]
  tags    = var.tags
}

resource "aws_route53_resolver_firewall_rule_group" "runtime" {
  count = local.private_network_enabled ? 1 : 0

  name = local.private_network.names.dns_rule_group
  tags = var.tags
}

resource "aws_route53_resolver_firewall_rule" "runtime_allowed" {
  count = local.private_network_enabled ? 1 : 0

  name                               = local.private_network.names.dns_allow_rule
  action                             = "ALLOW"
  firewall_domain_redirection_action = "TRUST_REDIRECTION_DOMAIN"
  firewall_domain_list_id            = aws_route53_resolver_firewall_domain_list.runtime_allowed[0].id
  firewall_rule_group_id             = aws_route53_resolver_firewall_rule_group.runtime[0].id
  priority                           = 100
}

resource "aws_route53_resolver_firewall_rule" "runtime_blocked" {
  count = local.private_network_enabled ? 1 : 0

  name                    = local.private_network.names.dns_block_rule
  action                  = "BLOCK"
  block_response          = "NXDOMAIN"
  firewall_domain_list_id = aws_route53_resolver_firewall_domain_list.runtime_blocked[0].id
  firewall_rule_group_id  = aws_route53_resolver_firewall_rule_group.runtime[0].id
  priority                = 200
}

resource "aws_lambda_invocation" "private_network_check" {
  count = local.private_network_enabled ? 1 : 0

  function_name   = aws_lambda_function.governor_renewal.function_name
  input           = jsonencode({ operation = "validatePrivateNetwork" })
  lifecycle_scope = "CREATE_ONLY"
  triggers = {
    governed_runtime_arns = jsonencode(local.governed_runtime_arns)
    vpc_id                = local.private_network.vpc_id
  }

  depends_on = [
    time_sleep.renewal_iam_propagation,
    aws_iam_role_policy.execution["governor_renewal"],
  ]
}

resource "aws_route53_resolver_firewall_rule_group_association" "runtime" {
  count = local.private_network_enabled ? 1 : 0

  name                   = local.private_network.names.dns_association
  firewall_rule_group_id = aws_route53_resolver_firewall_rule_group.runtime[0].id
  mutation_protection    = "ENABLED"
  priority               = 101
  vpc_id                 = local.private_network.vpc_id
  tags                   = var.tags

  depends_on = [aws_lambda_invocation.private_network_check]
}

resource "aws_wafv2_ip_set" "entry" {
  count = local.private_network_enabled ? 1 : 0

  name               = local.private_network.names.entry_ip_set
  scope              = "REGIONAL"
  ip_address_version = "IPV4"
  addresses          = local.private_network.entry_ipv4_cidrs
  tags               = var.tags
}

resource "aws_wafv2_web_acl" "entry" {
  count = local.private_network_enabled ? 1 : 0

  name  = local.private_network.names.entry_web_acl
  scope = "REGIONAL"
  tags  = var.tags

  default_action {
    block {}
  }

  rule {
    name     = local.private_network.names.entry_allow_rule
    priority = 1

    action {
      allow {}
    }

    statement {
      ip_set_reference_statement {
        arn = aws_wafv2_ip_set.entry[0].arn
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = local.private_network.names.entry_allow_rule_metric
      sampled_requests_enabled   = true
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = local.private_network.names.entry_web_acl_metric
    sampled_requests_enabled   = true
  }
}

resource "aws_wafv2_web_acl_association" "entry" {
  count = local.private_network_enabled ? 1 : 0

  resource_arn = aws_bedrockagentcore_gateway.entry[0].gateway_arn
  web_acl_arn  = aws_wafv2_web_acl.entry[0].arn
}

resource "aws_vpc_endpoint" "runtime_interface" {
  for_each = local.private_network_enabled ? local.runtime_interface_endpoint_services : {}

  vpc_id              = local.private_network.vpc_id
  service_name        = each.value
  vpc_endpoint_type   = "Interface"
  private_dns_enabled = true
  subnet_ids          = local.private_network.subnet_ids
  security_group_ids  = local.private_network.endpoint_security_group_ids
  tags                = var.tags
}

resource "aws_vpc_endpoint" "runtime_s3" {
  count = local.private_network_enabled ? 1 : 0

  # AgentCore Runtime V2 reads ECR image layers from S3 through this gateway endpoint.
  vpc_id            = local.private_network.vpc_id
  service_name      = "com.amazonaws.${var.aws_region}.s3"
  vpc_endpoint_type = "Gateway"
  route_table_ids   = local.private_network.route_table_ids
  tags              = var.tags
}
