variable "name" {
  description = "Name prefix for every resource"
  type        = string
  default     = "lockhaven"
}

variable "environment" {
  description = "Environment label, also used in the parameter path"
  type        = string
  default     = "prod"
}

variable "region" {
  description = "AWS region"
  type        = string
  default     = "us-east-1"
}

variable "vpc_cidr" {
  description = "CIDR block for the VPC. Must not overlap the WireGuard range or any site LAN routed over the tunnel."
  type        = string
  default     = "10.90.0.0/16"
}

variable "instance_type" {
  description = "EC2 instance type for the hub. Images are published for x86_64, so stay on an x86 family unless arm64 images are added."
  type        = string
  default     = "t3.small"
}

variable "root_volume_gb" {
  description = "Size of the hub's root volume"
  type        = number
  default     = 40
}

variable "ssh_public_key" {
  description = "Optional SSH public key for the hub. Leave empty to rely on SSM Session Manager only."
  type        = string
  default     = ""
}

variable "ssh_allowed_cidrs" {
  description = "IPv4 CIDR ranges allowed to reach SSH. Empty keeps port 22 closed."
  type        = list(string)
  default     = []
}

variable "db_instance_class" {
  description = "RDS instance class"
  type        = string
  default     = "db.t4g.micro"
}

variable "db_allocated_storage_gb" {
  description = "RDS storage in GB"
  type        = number
  default     = 20
}

variable "db_engine_version" {
  description = "PostgreSQL major version. Matches the postgres:16 container used today."
  type        = string
  default     = "16"
}

variable "db_multi_az" {
  description = "Run a standby database in a second availability zone. Roughly doubles the database cost."
  type        = bool
  default     = false
}

variable "db_backup_retention_days" {
  description = "Days of automated backups and point-in-time restore"
  type        = number
  default     = 14
}

variable "db_deletion_protection" {
  description = "Block accidental deletion of the database"
  type        = bool
  default     = true
}

variable "github_repository" {
  description = "owner/name of the GitHub repository allowed to deploy through OIDC. Empty skips the deploy role."
  type        = string
  default     = ""
}

variable "github_environment" {
  description = "GitHub environment the Deploy workflow runs in. It must require a reviewer and allow only the main branch."
  type        = string
  default     = "production"
}

variable "github_oidc_provider_arn" {
  description = "ARN of an existing GitHub OIDC provider in this account. Empty creates one when github_repository is set."
  type        = string
  default     = ""
}

variable "ssh_certificate_key" {
  description = "Keep the older P-256 KMS key that signs SSH session certificates. New hubs use ssh_certificate_key_p384 instead."
  type        = bool
  default     = false
}

variable "ssh_certificate_key_p384" {
  description = "Create the P-384 KMS key that signs SSH session certificates. See docs/ssh-certificates.md."
  type        = bool
  default     = false
}
