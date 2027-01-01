terraform {
  required_version = ">= 1.7"
  required_providers {
    aws     = { source = "hashicorp/aws", version = "~> 6.0" }
    archive = { source = "hashicorp/archive", version = "~> 2.0" }
  }
}

provider "aws" {
  region = var.region
}

data "aws_caller_identity" "current" {}

# The site bucket already exists and is managed elsewhere. This stack only writes two objects.
data "aws_s3_bucket" "site" {
  bucket = var.site_bucket
}

# --- State and alerts --------------------------------------------------------

resource "aws_dynamodb_table" "pulse" {
  name         = var.name
  billing_mode = "PROVISIONED" # the always-free allowance applies to provisioned capacity only
  # 25 read and 25 write units are free per region
  read_capacity  = 5
  write_capacity = 5
  hash_key       = "pk"
  range_key      = "sk"

  attribute {
    name = "pk"
    type = "S"
  }
  attribute {
    name = "sk"
    type = "S"
  }
  ttl {
    attribute_name = "expiresAt"
    enabled        = true
  }
}

resource "aws_sns_topic" "alerts" {
  name = "${var.name}-alerts"
}

resource "aws_sns_topic_subscription" "email" {
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

# --- Checker -----------------------------------------------------------------

data "archive_file" "checker" {
  type        = "zip"
  source_dir  = "${path.module}/../src"
  output_path = "${path.module}/.build/checker.zip"
}

resource "aws_cloudwatch_log_group" "checker" {
  name              = "/aws/lambda/${var.name}"
  retention_in_days = 14
}

resource "aws_lambda_function" "checker" {
  function_name    = var.name
  role             = aws_iam_role.checker.arn
  runtime          = "nodejs24.x"
  architectures    = ["arm64"]
  handler          = "handler.handler"
  filename         = data.archive_file.checker.output_path
  source_code_hash = data.archive_file.checker.output_base64sha256
  memory_size      = 512 # CPU scales with memory; at 128 MB the probe mostly measured itself
  timeout          = 60

  environment {
    variables = {
      TABLE_NAME    = aws_dynamodb_table.pulse.name
      TOPIC_ARN     = aws_sns_topic.alerts.arn
      BUCKET        = data.aws_s3_bucket.site.id
      STATUS_KEY    = "status-data/status.json"
      SLO_OBJECTIVE = tostring(var.slo_objective)
      TARGETS       = jsonencode(var.targets)
    }
  }

  # Code is released by the deploy workflow after the first apply
  lifecycle {
    ignore_changes = [filename, source_code_hash]
  }

  depends_on = [aws_cloudwatch_log_group.checker, aws_iam_role_policy.checker]
}

# A failed run is not retried: the next scheduled run does the job without double counting
resource "aws_lambda_function_event_invoke_config" "checker" {
  function_name          = aws_lambda_function.checker.function_name
  maximum_retry_attempts = 0
  # A throttled run is dropped instead of arriving hours late and being counted twice
  maximum_event_age_in_seconds = 60
}

resource "aws_scheduler_schedule" "checker" {
  name                = var.name
  schedule_expression = "rate(${var.interval_minutes} minutes)"

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = aws_lambda_function.checker.arn
    role_arn = aws_iam_role.scheduler.arn
  }
}

# --- Who watches the watcher -------------------------------------------------

resource "aws_cloudwatch_metric_alarm" "errors" {
  alarm_name          = "${var.name}-errors"
  namespace           = "AWS/Lambda"
  metric_name         = "Errors"
  dimensions          = { FunctionName = aws_lambda_function.checker.function_name }
  statistic           = "Sum"
  period              = var.interval_minutes * 60
  evaluation_periods  = 3
  datapoints_to_alarm = 2 # also catches failures on every other run
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}

resource "aws_cloudwatch_metric_alarm" "stopped" {
  alarm_name          = "${var.name}-not-running"
  namespace           = "AWS/Lambda"
  metric_name         = "Invocations"
  dimensions          = { FunctionName = aws_lambda_function.checker.function_name }
  statistic           = "Sum"
  period              = var.interval_minutes * 60
  evaluation_periods  = 3
  threshold           = 1
  comparison_operator = "LessThanThreshold"
  treat_missing_data  = "breaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  ok_actions          = [aws_sns_topic.alerts.arn]
}
