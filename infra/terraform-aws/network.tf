data "aws_availability_zones" "available" {
  state = "available"
}

locals {
  azs = slice(data.aws_availability_zones.available.names, 0, 2)
}

resource "aws_vpc" "main" {
  cidr_block           = var.vpc_cidr
  enable_dns_support   = true
  enable_dns_hostnames = true

  tags = { Name = "${var.name}-${var.environment}" }
}

resource "aws_internet_gateway" "main" {
  vpc_id = aws_vpc.main.id

  tags = { Name = "${var.name}-${var.environment}" }
}

# The hub sits in a public subnet with an Elastic IP. There is no NAT gateway:
# the database subnets need no route to the internet.
resource "aws_subnet" "public" {
  count = 2

  vpc_id                  = aws_vpc.main.id
  cidr_block              = cidrsubnet(var.vpc_cidr, 8, count.index)
  availability_zone       = local.azs[count.index]
  map_public_ip_on_launch = false

  tags = { Name = "${var.name}-${var.environment}-public-${count.index}" }
}

resource "aws_subnet" "database" {
  count = 2

  vpc_id            = aws_vpc.main.id
  cidr_block        = cidrsubnet(var.vpc_cidr, 8, count.index + 10)
  availability_zone = local.azs[count.index]

  tags = { Name = "${var.name}-${var.environment}-db-${count.index}" }
}

resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id

  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.main.id
  }

  tags = { Name = "${var.name}-${var.environment}-public" }
}

resource "aws_route_table_association" "public" {
  count = 2

  subnet_id      = aws_subnet.public[count.index].id
  route_table_id = aws_route_table.public.id
}

resource "aws_security_group" "hub" {
  name        = "${var.name}-${var.environment}-hub"
  description = "Lockhaven hub: HTTPS and WireGuard"
  vpc_id      = aws_vpc.main.id

  tags = { Name = "${var.name}-${var.environment}-hub" }
}

resource "aws_vpc_security_group_ingress_rule" "hub_http" {
  security_group_id = aws_security_group.hub.id
  description       = "HTTP for ACME challenges and redirect"
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_ingress_rule" "hub_https" {
  security_group_id = aws_security_group.hub.id
  description       = "HTTPS"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_ingress_rule" "hub_wireguard" {
  security_group_id = aws_security_group.hub.id
  description       = "WireGuard"
  ip_protocol       = "udp"
  from_port         = 51820
  to_port           = 51820
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_ingress_rule" "hub_wireguard_backup" {
  security_group_id = aws_security_group.hub.id
  description       = "WireGuard backup port"
  ip_protocol       = "udp"
  from_port         = 8443
  to_port           = 8443
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_vpc_security_group_ingress_rule" "hub_ssh" {
  for_each = toset(var.ssh_allowed_cidrs)

  security_group_id = aws_security_group.hub.id
  description       = "SSH"
  ip_protocol       = "tcp"
  from_port         = 22
  to_port           = 22
  cidr_ipv4         = each.value
}

resource "aws_vpc_security_group_egress_rule" "hub_all" {
  security_group_id = aws_security_group.hub.id
  description       = "All outbound"
  ip_protocol       = "-1"
  cidr_ipv4         = "0.0.0.0/0"
}

resource "aws_security_group" "database" {
  name        = "${var.name}-${var.environment}-db"
  description = "Lockhaven database: PostgreSQL from the hub only"
  vpc_id      = aws_vpc.main.id

  tags = { Name = "${var.name}-${var.environment}-db" }
}

resource "aws_vpc_security_group_ingress_rule" "database_from_hub" {
  security_group_id            = aws_security_group.database.id
  description                  = "PostgreSQL from the hub"
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
  referenced_security_group_id = aws_security_group.hub.id
}
