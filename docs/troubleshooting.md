# Troubleshooting

## The status page says its data is stale

```bash
aws logs tail /aws/lambda/pulse --since 30m
```

No new lines means the schedule is not invoking the function: check EventBridge Scheduler. Errors
name the target and the failing call.

## No alert emails

```bash
aws sns list-subscriptions-by-topic --topic-arn <alerts-topic-arn>
```

A subscription showing `PendingConfirmation` delivers nothing until the emailed link is clicked.

## A target shows as down but loads in your browser

Find the check in the logs. The `detail` field holds the network error:

| detail | Meaning |
| --- | --- |
| `ENOTFOUND` | DNS does not resolve the name |
| `ECONNREFUSED` | Nothing is listening on the port |
| `CERT_HAS_EXPIRED` | The certificate is out of date |

An `error` of `timed out` means no answer in 10 seconds. `expected text not found` means the page
loaded without the configured `expect` string.

## A target shows as pending

The function could not read or write that target's data. The log error names it; check DynamoDB
throttling and the function role.
