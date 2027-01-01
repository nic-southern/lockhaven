data "aws_ssm_parameter" "ubuntu" {
  name = "/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id"
}

locals {
  parameter_prefix = "/${var.name}/${var.environment}"
}

resource "aws_key_pair" "hub" {
  count = var.ssh_public_key == "" ? 0 : 1

  key_name   = "${var.name}-${var.environment}"
  public_key = var.ssh_public_key
}

resource "aws_instance" "hub" {
  ami                    = data.aws_ssm_parameter.ubuntu.value
  instance_type          = var.instance_type
  subnet_id              = aws_subnet.public[0].id
  vpc_security_group_ids = [aws_security_group.hub.id]
  iam_instance_profile   = aws_iam_instance_profile.hub.name
  key_name               = one(aws_key_pair.hub[*].key_name)

  # The hub forwards packets for WireGuard peers, so traffic through it does
  # not always carry the instance's own address.
  source_dest_check = false

  # Same bootstrap as the droplet: Docker, WireGuard, ulogd2, host firewall.
  user_data = file("${path.module}/../cloud-init/user-data.yaml")

  metadata_options {
    http_tokens = "required"
    # Containers reach the metadata service through the Docker bridge.
    http_put_response_hop_limit = 2
  }

  root_block_device {
    volume_type = "gp3"
    volume_size = var.root_volume_gb
    encrypted   = true
  }

  tags = { Name = "${var.name}-${var.environment}-hub" }

  lifecycle {
    # A new Ubuntu image or an edited cloud-init must not replace a hub that
    # holds the tunnel keys.
    ignore_changes = [ami, user_data]
  }
}

# Devices enroll against this address, so it must survive instance replacement.
resource "aws_eip" "hub" {
  domain = "vpc"

  tags = { Name = "${var.name}-${var.environment}-hub" }
}

resource "aws_eip_association" "hub" {
  instance_id   = aws_instance.hub.id
  allocation_id = aws_eip.hub.id
}

data "aws_iam_policy_document" "hub_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["ec2.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "hub" {
  name               = "${var.name}-${var.environment}-hub"
  assume_role_policy = data.aws_iam_policy_document.hub_assume.json
}

# Shell access and remote commands through Session Manager, without SSH keys.
resource "aws_iam_role_policy_attachment" "hub_ssm" {
  role       = aws_iam_role.hub.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

data "aws_iam_policy_document" "hub" {
  statement {
    sid       = "ReadHubParameters"
    actions   = ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath"]
    resources = ["arn:aws:ssm:${var.region}:${data.aws_caller_identity.current.account_id}:parameter${local.parameter_prefix}/*"]
  }

  statement {
    sid       = "ReadDatabasePassword"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [aws_db_instance.main.master_user_secret[0].secret_arn]
  }

  statement {
    sid       = "UseSecretsKey"
    actions   = ["kms:Decrypt", "kms:Encrypt", "kms:GenerateDataKey", "kms:DescribeKey"]
    resources = [aws_kms_key.secrets.arn]
  }

  statement {
    sid       = "ListDataBucket"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.data.arn]
  }

  statement {
    sid       = "ReadWriteDataBucket"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.data.arn}/*"]
  }

  dynamic "statement" {
    for_each = var.ssh_certificate_key || var.ssh_certificate_key_p384 ? [1] : []

    content {
      sid     = "SignSshCertificates"
      actions = ["kms:GetPublicKey", "kms:Sign"]
      resources = concat(
        aws_kms_key.ssh_certificates[*].arn,
        aws_kms_key.ssh_certificates_p384[*].arn,
      )
    }
  }
}

resource "aws_iam_role_policy" "hub" {
  name   = "hub"
  role   = aws_iam_role.hub.id
  policy = data.aws_iam_policy_document.hub.json
}

resource "aws_iam_instance_profile" "hub" {
  name = "${var.name}-${var.environment}-hub"
  role = aws_iam_role.hub.name
}
