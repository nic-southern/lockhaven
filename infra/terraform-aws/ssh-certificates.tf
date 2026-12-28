# Signs SSH session certificates. Devices trust its public half, so losing the
# key means visiting them with the recovery key.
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
