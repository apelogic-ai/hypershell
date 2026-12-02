locals {
  node_postgres = var.database_driver == "node-postgres"
  data_api      = var.database_driver == "aws-data-api"
  managed_private_subnets = !local.node_postgres || var.managed_egress == null ? {} : {
    for subnet in var.managed_egress.private_subnets : subnet.name => subnet
  }
  api_private_subnet_ids = !local.node_postgres ? [] : var.managed_egress == null ? var.network.private_subnet_ids : [
    for subnet in var.managed_egress.private_subnets : aws_subnet.api_private[subnet.name].id
  ]
}

resource "aws_subnet" "api_private" {
  for_each = local.managed_private_subnets

  vpc_id                  = var.network.vpc_id
  availability_zone       = each.value.availability_zone
  cidr_block              = each.value.cidr_block
  map_public_ip_on_launch = false
  tags                    = merge(var.tags, { Name = each.value.name })
}

resource "aws_eip" "api" {
  count = local.node_postgres && var.managed_egress != null ? 1 : 0

  domain = "vpc"
  tags = merge(var.tags, {
    Name = var.managed_egress == null ? "" : var.managed_egress.eip_name
  })
}

resource "aws_nat_gateway" "api" {
  count = local.node_postgres && var.managed_egress != null ? 1 : 0

  allocation_id = aws_eip.api[0].id
  subnet_id     = var.managed_egress == null ? "" : var.managed_egress.public_subnet_id
  tags = merge(var.tags, {
    Name = var.managed_egress == null ? "" : var.managed_egress.nat_gateway_name
  })
}

resource "aws_route_table" "api_private" {
  count = local.node_postgres && var.managed_egress != null ? 1 : 0

  vpc_id = var.network.vpc_id
  tags = merge(var.tags, {
    Name = var.managed_egress == null ? "" : var.managed_egress.route_table_name
  })
}

resource "aws_route" "api_nat" {
  count = local.node_postgres && var.managed_egress != null ? 1 : 0

  route_table_id         = aws_route_table.api_private[0].id
  destination_cidr_block = "0.0.0.0/0"
  nat_gateway_id         = aws_nat_gateway.api[0].id
}

resource "aws_route_table_association" "api_private" {
  for_each = local.managed_private_subnets

  subnet_id      = aws_subnet.api_private[each.key].id
  route_table_id = aws_route_table.api_private[0].id
}
