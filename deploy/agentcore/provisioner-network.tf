# The connection provisioner's network. By default the function runs like the module's other functions, with
# Lambda's own network, which can reach the internet. From its first recipe the provisioner holds a decrypted
# secret, so an operator can put it in subnets that have no route out: it then reaches only the AWS services it
# calls, through interface endpoints whose policies admit its role alone.
#
# What this does not close: name resolution. A subnet without a route still resolves public names through the
# VPC's resolver. The module's DNS firewall for the runtime network covers that when it is on for the same VPC.
variable "connection_provisioner_network" {
  description = "Subnets with no route to the internet for the connection provisioner, and how it reaches AWS from them. Null leaves the function on Lambda's own network."
  type = object({
    subnet_ids = set(string)
    # Security groups to attach instead of the one the module creates. Their rules are the operator's.
    security_group_ids = optional(set(string), [])
    # Services that already have an interface endpoint with private DNS in the VPC, each with the ID of that
    # endpoint's security group: the module admits the function there instead of creating a second endpoint.
    existing_endpoints = optional(map(string), {})
  })
  default  = null
  nullable = true

  validation {
    condition = var.connection_provisioner_network == null || (
      length(var.connection_provisioner_network.subnet_ids) > 0 &&
      alltrue([for id in var.connection_provisioner_network.subnet_ids : startswith(id, "subnet-")]) &&
      alltrue([for id in var.connection_provisioner_network.security_group_ids : startswith(id, "sg-")]) &&
      alltrue([
        for service, group in var.connection_provisioner_network.existing_endpoints :
        contains(["kms", "bedrock-agentcore-control", "secretsmanager", "logs"], service) && startswith(group, "sg-")
      ])
    )
    error_message = "connection_provisioner_network needs at least one subnet ID; security groups by ID; and existing_endpoints as a map from kms, bedrock-agentcore-control, secretsmanager or logs to that endpoint's security group ID."
  }
}

variable "require_restricted_provisioner_network" {
  description = "Refuse to plan a governed install whose connection provisioner is not in a restricted network."
  type        = bool
  default     = false
}

locals {
  provisioner_network_enabled = !var.discovery_only && var.connection_provisioner_network != null
  provisioner_network = var.connection_provisioner_network == null ? {
    subnet_ids         = toset([])
    security_group_ids = toset([])
    existing_endpoints = {}
  } : var.connection_provisioner_network
  # What the provisioner calls: the key service to unwrap a value, and, for a recipe, the AgentCore control
  # API and Secrets Manager. Its own log lines are shipped by Lambda, not through its network.
  provisioner_endpoint_services = toset(["kms", "bedrock-agentcore-control", "secretsmanager"])
  provisioner_created_endpoints = local.provisioner_network_enabled ? setsubtract(
    local.provisioner_endpoint_services, keys(local.provisioner_network.existing_endpoints)
  ) : toset([])
  # The names the function resolves. When the module's DNS firewall guards the same VPC, they must be on its
  # allow list, or the firewall would refuse them along with everything else.
  provisioner_dns_domains = local.provisioner_network_enabled ? toset([
    for service in setunion(local.provisioner_endpoint_services, keys(local.provisioner_network.existing_endpoints)) :
    "${service}.${var.aws_region}.amazonaws.com"
  ]) : toset([])
  provisioner_own_security_group = local.provisioner_network_enabled && length(local.provisioner_network.security_group_ids) == 0
  # Keyed by names known at plan time: the module's own group, or each group the operator gave.
  provisioner_security_groups = local.provisioner_own_security_group ? {
    own = one(aws_security_group.connection_provisioner[*].id)
  } : { for id in local.provisioner_network.security_group_ids : id => id }
  provisioner_vpc_ids = distinct([for subnet in data.aws_subnet.connection_provisioner : subnet.vpc_id])
  provisioner_dns_firewall = (
    local.provisioner_network_enabled && local.private_network_enabled &&
    length(local.provisioner_vpc_ids) == 1 && contains(local.provisioner_vpc_ids, local.private_network.vpc_id)
  )
  provisioner_network_capability = (
    !local.provisioner_network_enabled ? "open" :
    local.provisioner_dns_firewall ? "no-route-with-dns-firewall" : "no-route"
  )
  # Only requests made as the provisioner's role pass an endpoint, so credentials brought in from elsewhere
  # cannot use it to reach another account.
  provisioner_endpoint_policy = local.provisioner_network_enabled ? jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = "*"
      Action    = "*"
      Resource  = "*"
      Condition = {
        ArnEquals = { "aws:PrincipalArn" = aws_iam_role.execution["connection_provisioner"].arn }
      }
    }]
  }) : null
}

data "aws_subnet" "connection_provisioner" {
  for_each = local.provisioner_network_enabled ? local.provisioner_network.subnet_ids : toset([])

  id = each.value
}

# The function's own group: it may open connections to the endpoints and to nothing else. Created without
# rules, so the allow-everything egress rule a new group starts with is removed.
resource "aws_security_group" "connection_provisioner" {
  count = local.provisioner_own_security_group ? 1 : 0

  name        = "${local.names.connection_provisioner_function}-function"
  description = "The connection provisioner: HTTPS to its AWS endpoints only."
  vpc_id      = one(local.provisioner_vpc_ids)
  tags        = var.tags

  lifecycle {
    precondition {
      condition     = length(local.provisioner_vpc_ids) == 1
      error_message = "The subnets in connection_provisioner_network must all be in one VPC."
    }
  }
}

resource "aws_security_group" "connection_provisioner_endpoints" {
  count = length(local.provisioner_created_endpoints) > 0 ? 1 : 0

  name        = "${local.names.connection_provisioner_function}-endpoints"
  description = "AWS endpoints of the connection provisioner: HTTPS from the provisioner only."
  vpc_id      = one(local.provisioner_vpc_ids)
  tags        = var.tags

  lifecycle {
    precondition {
      condition     = length(local.provisioner_vpc_ids) == 1
      error_message = "The subnets in connection_provisioner_network must all be in one VPC."
    }
  }
}

resource "aws_vpc_security_group_egress_rule" "connection_provisioner_to_endpoints" {
  count = local.provisioner_own_security_group && length(local.provisioner_created_endpoints) > 0 ? 1 : 0

  security_group_id            = aws_security_group.connection_provisioner[0].id
  referenced_security_group_id = aws_security_group.connection_provisioner_endpoints[0].id
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
  description                  = "HTTPS to the endpoints of the connection provisioner."
  tags                         = var.tags
}

resource "aws_vpc_security_group_egress_rule" "connection_provisioner_to_existing_endpoint" {
  for_each = local.provisioner_own_security_group ? local.provisioner_network.existing_endpoints : {}

  security_group_id            = aws_security_group.connection_provisioner[0].id
  referenced_security_group_id = each.value
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
  description                  = "HTTPS to the existing ${each.key} endpoint."
  tags                         = var.tags
}

resource "aws_vpc_security_group_ingress_rule" "connection_provisioner_endpoints" {
  for_each = length(local.provisioner_created_endpoints) > 0 ? local.provisioner_security_groups : {}

  security_group_id            = aws_security_group.connection_provisioner_endpoints[0].id
  referenced_security_group_id = each.value
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
  description                  = "HTTPS from the connection provisioner."
  tags                         = var.tags
}

# An endpoint the VPC already has: the function is admitted to its security group, and nothing else about it
# changes. Its policy stays whatever its owner set.
resource "aws_vpc_security_group_ingress_rule" "connection_provisioner_existing_endpoint" {
  for_each = {
    for pair in setproduct(keys(local.provisioner_network.existing_endpoints), keys(local.provisioner_security_groups)) :
    "${pair[0]}/${pair[1]}" => { service = pair[0], group = pair[1] }
    if local.provisioner_network_enabled
  }

  security_group_id            = local.provisioner_network.existing_endpoints[each.value.service]
  referenced_security_group_id = local.provisioner_security_groups[each.value.group]
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
  description                  = "HTTPS from the connection provisioner."
  tags                         = var.tags
}

resource "aws_vpc_endpoint" "connection_provisioner" {
  for_each = local.provisioner_created_endpoints

  vpc_id              = one(local.provisioner_vpc_ids)
  service_name        = "com.amazonaws.${var.aws_region}.${each.value}"
  vpc_endpoint_type   = "Interface"
  private_dns_enabled = true
  subnet_ids          = local.provisioner_network.subnet_ids
  security_group_ids  = [aws_security_group.connection_provisioner_endpoints[0].id]
  policy              = local.provisioner_endpoint_policy
  tags                = var.tags
}
