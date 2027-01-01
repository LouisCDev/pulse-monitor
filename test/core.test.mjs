import test from 'node:test';
import assert from 'node:assert/strict';
import { FAILURES_TO_OPEN, run, sloSummary, transition } from '../src/core.mjs';
import { probe } from '../src/probe.mjs';

const target = { id: 'site', name: 'Site', url: 'https://example.com' };
const up = { ok: true, ms: 100, error: null, certDaysLeft: 90 };
const down = { ok: false, ms: 10, error: 'HTTP 500', certDaysLeft: 90 };
const at = (minute) => new Date(Date.UTC(2026, 0, 1, 0, minute));

function apply(results) {
  let state;
  const alerts = [];
  results.forEach((result, i) => {
    const next = transition(state, result, target, at(i));
    state = next.state;
    alerts.push(...next.alerts.map((a) => a.subject));
  });
  return { state, alerts };
}

test('a single failure is not an incident', () => {
  const { state, alerts } = apply([up, down, up]);
  assert.equal(state.status, 'up');
  assert.deepEqual(alerts, []);
});

test('consecutive failures open one incident and recovery closes it', () => {
  const { state, alerts } = apply([up, ...Array(FAILURES_TO_OPEN + 2).fill(down), up]);
  assert.deepEqual(alerts, ['DOWN: Site', 'RECOVERED: Site']);
  assert.equal(state.incidents.length, 1);
  assert.ok(state.incidents[0].end);
});

test('certificate warning is sent once', () => {
  const expiring = { ...up, certDaysLeft: 5 };
  assert.deepEqual(apply([expiring, expiring]).alerts, ['CERTIFICATE: Site']);
});

test('SLO summary computes availability, latency and error budget', () => {
  const slo = sloSummary([{ checks: 1000, failures: 1, latencySum: 99_900 }], 0.999);
  assert.equal(slo.availability, 0.999);
  assert.equal(slo.avgLatencyMs, 100);
  assert.ok(Math.abs(slo.errorBudgetRemaining) < 1e-9);
});

test('SLO summary with no data reports nothing rather than 100%', () => {
  assert.equal(sloSummary([], 0.999).availability, null);
});

function memoryStore() {
  const states = new Map();
  const days = new Map();
  return {
    getState: async (id) => states.get(id),
    putState: async (id, s) => states.set(id, s),
    bumpDay: async (id, day, r) => {
      const d = days.get(`${id}/${day}`) ?? { checks: 0, failures: 0, latencySum: 0 };
      d.checks += 1;
      d.failures += r.ok ? 0 : 1;
      d.latencySum += r.ok ? r.ms : 0;
      days.set(`${id}/${day}`, d);
    },
    getDays: async (id) => [...days].filter(([k]) => k.startsWith(`${id}/`)).map(([, v]) => v),
  };
}

test('run publishes a report that keeps error causes private', async () => {
  const store = memoryStore();
  const alerts = [];
  let published;
  const deps = { targets: [target], objective: 0.999, store, probe: async () => down, notify: async (a) => alerts.push(a), publish: async (s) => { published = s; } };

  await run({ ...deps, now: at(0) });
  await run({ ...deps, now: at(5) });

  assert.equal(published.targets[0].status, 'down');
  assert.equal(published.targets[0].checks, 2);
  assert.equal(alerts.length, 1);
  assert.ok(!JSON.stringify(published).includes('HTTP 500'));
});

test('an alert that fails to send is retried on the next run', async () => {
  const store = memoryStore();
  let attempts = 0;
  const deps = { targets: [target], objective: 0.999, store, probe: async () => down, publish: async () => {}, notify: async () => { attempts += 1; if (attempts === 1) throw new Error('SNS unavailable'); } };

  await run({ ...deps, now: at(0) });
  await assert.rejects(run({ ...deps, now: at(5) }));
  await run({ ...deps, now: at(10) });

  assert.equal(attempts, 2);
});

test('probe checks status code and expected text', async () => {
  const certImpl = async () => 30;
  const respond = (status, body) => ({ fetchImpl: async () => ({ status, text: async () => body }), certImpl });

  assert.equal((await probe({ ...target, expect: 'hello' }, respond(200, 'hello'))).ok, true);
  assert.equal((await probe({ ...target, expect: 'hello' }, respond(200, 'bye'))).error, 'expected text not found');
  assert.equal((await probe(target, respond(503, ''))).error, 'HTTP 503');
  assert.equal((await probe(target, { fetchImpl: async () => { throw new Error('refused'); }, certImpl })).error, 'connection failed');
});

test('one broken target does not stop the others from being checked and published', async () => {
  const store = memoryStore();
  const other = { id: 'other', name: 'Other', url: 'https://example.org' };
  const getState = store.getState;
  store.getState = async (id) => { if (id === 'site') throw new Error('table throttled'); return getState(id); };
  let published;

  await assert.rejects(run({ targets: [target, other], objective: 0.999, store, probe: async () => up, notify: async () => {}, publish: async (s) => { published = s; }, now: at(0) }), /site: table throttled/);

  assert.deepEqual(published.targets.map((t) => t.status), ['unknown', 'up']);
});

test('an incident is recorded and reported even if the alert could not be sent before recovery', async () => {
  const store = memoryStore();
  const sent = [];
  let broken = true;
  let result = down;
  const deps = { targets: [target], objective: 0.999, store, probe: async () => result, publish: async () => {}, notify: async (a) => { if (broken) throw new Error('SNS unavailable'); sent.push(a.subject); } };

  await run({ ...deps, now: at(0) });
  await assert.rejects(run({ ...deps, now: at(5) }));
  broken = false;
  result = up;
  await run({ ...deps, now: at(10) });

  assert.deepEqual(sent, ['DOWN: Site', 'RECOVERED: Site']);
  assert.equal((await store.getState('site')).incidents.length, 1);
});

test('an expired certificate is described as expired', () => {
  const { alerts } = transition(undefined, { ...up, certDaysLeft: -3 }, target, at(0));
  assert.match(alerts[0].message, /has expired/);
});

test('probe reports a timeout and keeps the low level reason for the logs', async () => {
  const certImpl = async () => null;
  const fail = (error) => ({ certImpl, fetchImpl: async () => { throw error; } });

  assert.equal((await probe(target, fail(Object.assign(new Error('slow'), { name: 'TimeoutError' })))).error, 'timed out');
  const refused = await probe(target, fail(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } })));
  assert.equal(refused.detail, 'ECONNREFUSED');
});
