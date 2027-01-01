output "hub_public_ip" {
  description = "Elastic IP for the app and Guacamole DNS records and the WireGuard endpoint"
  value       = aws_eip.hub.public_ip
}

output "hub_instance_id" {
  description = "Instance ID for `aws ssm start-session --target`"
  value       = aws_instance.hub.id
}

output "database_endpoint" {
  description = "RDS hostname"
  value       = aws_db_instance.main.address
}

output "database_password_secret_arn" {
  description = "Secrets Manager secret that holds the database master password"
  value       = aws_db_instance.main.master_user_secret[0].secret_arn
}

output "parameter_prefix" {
  description = "SSM Parameter Store path the hub may read"
  value       = local.parameter_prefix
}

output "secrets_kms_key_arn" {
  description = "KMS key for SecureString parameters and the data bucket"
  value       = aws_kms_key.secrets.arn
}

output "data_bucket" {
  description = "S3 bucket for session recordings and backup archives"
  value       = aws_s3_bucket.data.bucket
}

output "deploy_role_arn" {
  description = "Role for the GitHub Deploy workflow, when github_repository is set"
  value       = one(aws_iam_role.deploy[*].arn)
}

output "ssh_certificate_key_arn" {
  description = "The older P-256 signing key, when ssh_certificate_key is set"
  value       = one(aws_kms_key.ssh_certificates[*].arn)
}

output "ssh_certificate_key_p384_arn" {
  description = "Value for SSH_CA_KMS_KEY_ID, when ssh_certificate_key_p384 is set"
  value       = one(aws_kms_key.ssh_certificates_p384[*].arn)
}
