variable "name" {
  type    = string
  default = "pulse"
}

variable "region" {
  type    = string
  default = "us-east-2"
}

variable "site_bucket" {
  description = "Existing private bucket behind CloudFront that serves the status page"
  type        = string
}

variable "alert_email" {
  type      = string
  sensitive = true
}

variable "deploy_subject" {
  description = "Exact GitHub OIDC subject allowed to deploy"
  type        = string
}

variable "interval_minutes" {
  type    = number
  default = 5
  validation {
    condition     = var.interval_minutes >= 2
    error_message = "Use 2 minutes or more."
  }
}

variable "slo_objective" {
  description = "Availability objective, for example 0.999"
  type        = number
  default     = 0.999
  validation {
    condition     = var.slo_objective > 0 && var.slo_objective < 1
    error_message = "Use a fraction between 0 and 1, for example 0.999 for 99.9%."
  }
}

# Targets are configuration only, never user input, so the checker cannot be aimed elsewhere
variable "targets" {
  type = list(object({
    id     = string
    name   = string
    url    = string
    expect = optional(string)
  }))
}

output "deploy_role_arn" {
  value = aws_iam_role.deploy.arn
}
