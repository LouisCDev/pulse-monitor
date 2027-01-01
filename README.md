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

## Objectives

- Notice an outage within two check intervals and send one email, then one on recovery
- Report availability and remaining error budget against a stated objective
- Notice when the monitor itself stops working
- Stay within AWS free allowances apart from a few cents of S3 requests

## Features

- HTTP status, expected-text, latency and TLS expiry checks
- Incidents open after two consecutive failures and close on recovery
- 30 day availability, average latency and remaining error budget
- Email alerts for outages, recovery and certificates close to or past expiry
- Alarms for the monitor itself
- Static status page with no public API to abuse

## Stack

Node.js 24, AWS Lambda, EventBridge Scheduler, DynamoDB, SNS, CloudWatch, S3, CloudFront,
Terraform, GitHub Actions with OIDC. No third-party runtime dependencies.

## How it works

1. EventBridge Scheduler starts one Lambda function every five minutes.
2. Each target is checked in parallel: one HTTPS request with a 10 second timeout, and one TLS
   connection to read the certificate dates.
3. The result updates the target's state and a daily rollup in DynamoDB.
4. A change of state sends an email through SNS.
5. The function writes `status.json` to S3, which the static status page reads.

## Monitoring logic

- **Availability** is successful checks divided by all checks in the last 30 days.
- **Error budget** is what the objective lets you fail. At 99.9% and 8,640 checks a month that is
  about 8 failed checks. Remaining budget is `1 - failures / (checks x (1 - objective))`.
- It is measured over checks that ran. Time when the monitor itself was down is not counted as
  downtime, and in the first days of data a single failure can use the whole budget.
- **Incidents** open on the second failure in a row, so one network blip does not send email.

## Key decisions

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the table of decisions and trade-offs.

## Security

- The checker can write exactly one S3 object and use one table and one topic.
- The deploy role is assumed through GitHub OIDC from `main` only; no AWS keys are stored.
- Targets come from Terraform, so visitors cannot point the checker at other addresses.
- Error details go to logs and email, never to the public status file.
- The certificate inspection connection skips verification so it can read a bad certificate's
  dates. No data is sent on it, and the HTTP check still verifies.

## Install and configure

You need Node.js 22 or later, Terraform 1.7 or later, AWS credentials, an S3 bucket served by
CloudFront, and a GitHub OIDC provider in the AWS account.

| Variable | Meaning | Default |
| --- | --- | --- |
| `site_bucket` | Bucket that serves the status page | required |
| `alert_email` | Where alerts go | required |
| `deploy_subject` | GitHub OIDC subject allowed to deploy | required |
| `targets` | List of `id`, `name`, `url` and optional `expect` text | required |
| `interval_minutes` | Minutes between checks, 2 or more | 5 |
| `slo_objective` | Fraction between 0 and 1 | 0.999 |

## Deploy

```bash
cd terraform
cp terraform.tfvars.example terraform.tfvars   # fill in your values
terraform init
terraform plan
terraform apply
```

Confirm the subscription email from AWS, or no alerts arrive. Then set the repository variables
`AWS_ROLE_ARN` (the `deploy_role_arn` output) and `BUCKET` and push to `main`, which tests the code,
releases the function and publishes the status page at `/status`. To roll back, revert the commit
and push. Terraform state is kept locally in `terraform/` and is not committed; use a remote backend
if more than one person applies changes.

## Test

```bash
node --test
```

The tests cover successful and failed checks, timeouts, incident opening and recovery, unsent
alerts, one target failing while others continue, certificate warnings and the error budget. They
use in-memory stand-ins, so they need no AWS account. The DynamoDB and S3 calls are not unit tested.

## Monitoring the monitor

- One log line of JSON per check, with latency and the underlying network error
- An alarm when two of the last three runs fail
- An alarm when the function stops being invoked
- The status page says its data is stale after 30 minutes

## Troubleshooting

See [docs/troubleshooting.md](docs/troubleshooting.md).

## Cost

At three targets every five minutes (about 8,700 runs a month), Lambda, DynamoDB, Scheduler, SNS
and two alarms are within AWS free allowances. S3 upload requests are not permanently free and cost
about $0.04 a month at this rate. Check current pricing for your account and region.

## Known limitations

- Checks run from one region, so a network problem there looks like an outage
- Latency is reported but has no objective or alert
- Two overlapping runs could count a check twice; nothing locks the state

## Future improvements

- Check from a second region to separate site failures from network failures
- Latency objectives alongside availability
- Burn-rate alerts
