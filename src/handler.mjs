// Lambda entry point: connects the monitoring logic to DynamoDB, SNS and S3.
// The AWS SDK ships with the Lambda Node.js runtime, so there is nothing to bundle.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { PublishCommand, SNSClient } from '@aws-sdk/client-sns';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { run } from './core.mjs';
import { probe } from './probe.mjs';

const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const sns = new SNSClient({});
const s3 = new S3Client({});

const { TABLE_NAME, TOPIC_ARN, BUCKET, STATUS_KEY, TARGETS, SLO_OBJECTIVE } = process.env;
const RETENTION_DAYS = 35;

const store = {
  async getState(id) {
    const { Item } = await db.send(new GetCommand({ TableName: TABLE_NAME, Key: { pk: id, sk: 'state' } }));
    return Item?.state;
  },
  async putState(id, state) {
    await db.send(new PutCommand({ TableName: TABLE_NAME, Item: { pk: id, sk: 'state', state } }));
  },
  // One rollup item per target per day keeps a 30 day query to about 30 small items.
  async bumpDay(id, day, result) {
    await db.send(new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { pk: id, sk: `day#${day}` },
      UpdateExpression: 'ADD checks :one, failures :fail, latencySum :ms SET expiresAt = :ttl',
      ExpressionAttributeValues: {
        ':one': 1,
        ':fail': result.ok ? 0 : 1,
        ':ms': result.ok ? result.ms : 0,
        ':ttl': Math.floor(Date.parse(day) / 1000) + RETENTION_DAYS * 86_400,
      },
    }));
  },
  async getDays(id, since) {
    const { Items } = await db.send(new QueryCommand({
      TableName: TABLE_NAME,
      KeyConditionExpression: 'pk = :id AND sk BETWEEN :from AND :to',
      ExpressionAttributeValues: { ':id': id, ':from': `day#${since}`, ':to': 'day#~' },
    }));
    return Items;
  },
};

export async function handler() {
  await run({
    targets: JSON.parse(TARGETS),
    objective: Number(SLO_OBJECTIVE),
    store,
    probe,
    log: (entry) => console.log(JSON.stringify(entry)),
    notify: ({ subject, message }) =>
      sns.send(new PublishCommand({ TopicArn: TOPIC_ARN, Subject: subject.slice(0, 100), Message: message })),
    publish: (status) =>
      s3.send(new PutObjectCommand({
        Bucket: BUCKET,
        Key: STATUS_KEY,
        Body: JSON.stringify(status),
        ContentType: 'application/json',
        CacheControl: 'max-age=60',
      })),
  });
}
