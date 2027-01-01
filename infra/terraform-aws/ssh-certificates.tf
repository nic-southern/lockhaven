# Signs SSH session certificates. Devices trust its public half, so losing the
# key means visiting them with the recovery key.

# The older P-256 key. Its type can't be changed in place, so it stays until
# every device trusts the P-384 key below.
# KMS cannot rotate signing keys automatically.
# nosemgrep: terraform.aws.security.aws-kms-no-rotation.aws-kms-no-rotation
resource "aws_kms_key" "ssh_certificates" {
  count = var.ssh_certificate_key ? 1 : 0

  description              = "${var.name} ${var.environment} SSH session certificates"
  key_usage                = "SIGN_VERIFY"
  customer_master_key_spec = "ECC_NIST_P256"
  deletion_window_in_days  = 30

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_kms_alias" "ssh_certificates" {
  count = var.ssh_certificate_key ? 1 : 0

  name          = "alias/${var.name}-${var.environment}-ssh-certificates"
  target_key_id = aws_kms_key.ssh_certificates[0].key_id
}

# nosemgrep: terraform.aws.security.aws-kms-no-rotation.aws-kms-no-rotation
resource "aws_kms_key" "ssh_certificates_p384" {
  count = var.ssh_certificate_key_p384 ? 1 : 0

  description              = "${var.name} ${var.environment} SSH session certificates (P-384)"
  key_usage                = "SIGN_VERIFY"
  customer_master_key_spec = "ECC_NIST_P384"
  deletion_window_in_days  = 30

  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_kms_alias" "ssh_certificates_p384" {
  count = var.ssh_certificate_key_p384 ? 1 : 0

  name          = "alias/${var.name}-${var.environment}-ssh-certificates-p384"
  target_key_id = aws_kms_key.ssh_certificates_p384[0].key_id
}
