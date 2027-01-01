# Architecture

```mermaid
flowchart LR
  S[EventBridge Scheduler] -->|every 5 min| L[Lambda checker]
  L -->|HTTPS + TLS check| T[Monitored sites]
  L <--> D[(DynamoDB)]
  L -->|state changes| N[SNS email]
  L -->|status.json| B[(Private S3 bucket)]
  B --> CF[CloudFront] --> V[Visitor: /status]
  CW[CloudWatch alarms] -->|errors or not running| N
  GH[GitHub Actions] -->|OIDC| L
  GH -->|status.html| B
```

## Decisions

| Decision | Reason | Trade-off |
| --- | --- | --- |
| Publish a static JSON file instead of a public API | Visitors never trigger compute, so traffic or abuse cannot run up Lambda costs | Data is as old as the last run |
| Daily rollups instead of one item per check | A 30 day SLO reads about 30 small items per target | No per-check history beyond the last 48 |
| Provisioned DynamoDB capacity | The always-free allowance does not cover on-demand | Capacity must be raised for many targets |
| Alert after two consecutive failures | Ignores single network blips | Detection takes up to two intervals |
| Targets set in Terraform | The checker cannot be pointed at arbitrary addresses | Adding a site needs an apply |

## Data

One table, `pk` = target ID.

| `sk` | Contents | Expiry |
| --- | --- | --- |
| `state` | status, consecutive failures, last 48 checks, incidents | none |
| `day#YYYY-MM-DD` | check count, failure count, latency sum | 35 days |

## Failure handling

- An alert that cannot be sent is stored with the target's state and retried on the next run.
- One target that fails to process is published as pending and does not stop the others; the run
  then fails so the error alarm sees it.
- Lambda does not retry a failed run; the next schedule covers it, which avoids double counting.
  The scheduler delivers at least once, so a rare duplicate run is possible.
- One alarm fires on errors, another when the checker stops running.
- The status page says its data is stale if it is more than 30 minutes old.
- Error causes go to email only and are not published.

## Security

Separate least-privilege roles for the checker, the scheduler and deployment. The checker can write
one S3 object. The deploy role works only from `main`, and can update the function code and upload
the status page. No AWS keys are stored in GitHub.

## Delivery

Pull requests run tests and `terraform validate`. A push to `main` runs the same checks, then
releases the Lambda code and the status page. Infrastructure is applied with Terraform. To roll
back, revert the commit and push.
