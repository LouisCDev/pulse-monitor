# Pulse

A serverless uptime and SLO monitor on AWS. It checks websites on a schedule, emails when one goes
down or recovers, and publishes a status page with availability and error budgets.

**Live:** [louisl.dev/status](https://louisl.dev/status)

![Status page with a capture of live data](docs/status-page.png)

## Architecture

![pulse architecture on AWS](docs/architecture.png)

## Problem

A site can be broken for days before its owner notices. Hosted monitoring services solve this;
Pulse shows how the same pieces (probing, incident detection, SLOs, alerting and monitoring the
monitor) fit together at very low cost.

## Features

- HTTP status, expected-text, latency and TLS expiry checks
- Incidents open after two consecutive failures and close on recovery
- 30 day availability, average latency and remaining error budget
- Email alerts for outages, recovery and certificates close to expiry
- Alarms for the monitor itself
- Static status page with no public API to abuse

## Stack

Node.js 24, AWS Lambda, EventBridge Scheduler, DynamoDB, SNS, CloudWatch, S3, CloudFront,
Terraform, GitHub Actions with OIDC. No third-party runtime dependencies.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the diagram and design decisions.

## Setup

You need Node.js 22 or later, Terraform 1.7 or later, AWS credentials, an S3 bucket served by
CloudFront, and a GitHub OIDC provider in the AWS account.

```bash
node --test
cd terraform
cp terraform.tfvars.example terraform.tfvars   # fill in your values
terraform init
terraform plan
terraform apply
```

Confirm the subscription email from AWS, or no alerts arrive.

## Deployment

Set the repository variables `AWS_ROLE_ARN` (the `deploy_role_arn` output) and `BUCKET`, then push
to `main`. The status page is served at `/status`, assuming CloudFront rewrites clean URLs to
`.html`.

## Cost

At three targets every five minutes (about 8,700 runs a month), Lambda, DynamoDB, Scheduler, SNS
and two alarms are within AWS free allowances. S3 upload requests are not permanently free and cost
about $0.04 a month at this rate. Check current pricing for your account and region.

## Next steps

- Check from a second region to separate site failures from network failures
- Latency objectives alongside availability
- Burn-rate alerts
