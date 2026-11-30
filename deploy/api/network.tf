locals {
  managed_private_subnets = var.managed_egress == null ? {} : {
    for subnet in var.managed_egress.private_subnets : subnet.name => subnet
  }
  api_private_subnet_ids = var.managed_egress == null ? var.network.private_subnet_ids : [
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
  count = var.managed_egress == null ? 0 : 1

  domain = "vpc"
  tags = merge(var.tags, {
    Name = var.managed_egress == null ? "" : var.managed_egress.eip_name
  })
}

resource "aws_nat_gateway" "api" {
  count = var.managed_egress == null ? 0 : 1

  allocation_id = aws_eip.api[0].id
  subnet_id     = var.managed_egress == null ? "" : var.managed_egress.public_subnet_id
  tags = merge(var.tags, {
    Name = var.managed_egress == null ? "" : var.managed_egress.nat_gateway_name
  })
}

resource "aws_route_table" "api_private" {
  count = var.managed_egress == null ? 0 : 1

  vpc_id = var.network.vpc_id
  tags = merge(var.tags, {
    Name = var.managed_egress == null ? "" : var.managed_egress.route_table_name
  })
}

resource "aws_route" "api_nat" {
  count = var.managed_egress == null ? 0 : 1

  route_table_id         = aws_route_table.api_private[0].id
  destination_cidr_block = "0.0.0.0/0"
  nat_gateway_id         = aws_nat_gateway.api[0].id
}

resource "aws_route_table_association" "api_private" {
  for_each = local.managed_private_subnets

  subnet_id      = aws_subnet.api_private[each.key].id
  route_table_id = aws_route_table.api_private[0].id
}
