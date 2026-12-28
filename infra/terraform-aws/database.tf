resource "aws_db_subnet_group" "main" {
  name       = "${var.name}-${var.environment}"
  subnet_ids = aws_subnet.database[*].id
}

# One instance holds both databases: `nms_vpn` (control plane, created here)
# and `guacamole_db` (session gateway, created during migration; see README).
# Database logs stay in RDS; they are not exported to CloudWatch.
# nosemgrep: terraform.aws.security.aws-db-instance-no-logging.aws-db-instance-no-logging
resource "aws_db_instance" "main" {
  identifier = "${var.name}-${var.environment}"

  engine                     = "postgres"
  engine_version             = var.db_engine_version
  auto_minor_version_upgrade = true
  instance_class             = var.db_instance_class

  allocated_storage     = var.db_allocated_storage_gb
  max_allocated_storage = var.db_allocated_storage_gb * 5
  storage_type          = "gp3"
  storage_encrypted     = true

  db_name  = "nms_vpn"
  username = "postgres"
  # RDS generates the password and keeps it in Secrets Manager, so it never
  # appears in Terraform state or variables.
  manage_master_user_password = true

  db_subnet_group_name   = aws_db_subnet_group.main.name
  vpc_security_group_ids = [aws_security_group.database.id]
  publicly_accessible    = false
  multi_az               = var.db_multi_az

  backup_retention_period   = var.db_backup_retention_days
  backup_window             = "07:00-08:00"
  maintenance_window        = "sun:08:30-sun:09:30"
  copy_tags_to_snapshot     = true
  deletion_protection       = var.db_deletion_protection
  skip_final_snapshot       = false
  final_snapshot_identifier = "${var.name}-${var.environment}-final"

  performance_insights_enabled = true
  parameter_group_name         = aws_db_parameter_group.main.name
}

resource "aws_db_parameter_group" "main" {
  name   = "${var.name}-${var.environment}-pg${var.db_engine_version}"
  family = "postgres${var.db_engine_version}"

  # Per-statement statistics, which the droplet's container never had.
  parameter {
    name         = "shared_preload_libraries"
    value        = "pg_stat_statements"
    apply_method = "pending-reboot"
  }

  lifecycle {
    create_before_destroy = true
  }
}
