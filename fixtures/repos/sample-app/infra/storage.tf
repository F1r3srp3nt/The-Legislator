resource "aws_s3_bucket_lifecycle_configuration" "logs" {
  rule {
    id     = "expire-logs"
    status = "Enabled"
    expiration { days = 30 }
  }
}
locals { log_retention_days = 30 }
