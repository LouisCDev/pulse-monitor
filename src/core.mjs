// Monitoring logic with no AWS dependencies. Storage, notification and publishing are injected.

export const FAILURES_TO_OPEN = 2; // consecutive failures before an incident, to ignore blips
export const WINDOW_DAYS = 30;
export const RECENT_CHECKS = 48;
export const CERT_WARNING_DAYS = 14;
const MAX_INCIDENTS = 10;
const MAX_PENDING_ALERTS = 10;

export const dayOf = (date) => date.toISOString().slice(0, 10);

export function emptyState() {
  return { status: 'unknown', failures: 0, recent: [], incidents: [], certWarned: false };
}

/** Apply one check result to a target's state. Returns the new state and any alerts to send. */
export function transition(previous, result, target, now) {
  const state = structuredClone(previous ?? emptyState());
  const alerts = [];
  const at = now.toISOString();

  state.recent = [...state.recent, { at, ok: result.ok, ms: result.ms }].slice(-RECENT_CHECKS);
  state.lastCheck = at;
  state.lastError = result.ok ? null : result.error;
  state.certDaysLeft = result.certDaysLeft ?? state.certDaysLeft ?? null;

  if (result.ok) {
    state.failures = 0;
    if (state.status === 'down') {
      const incident = state.incidents[0];
      if (incident && !incident.end) incident.end = at;
      alerts.push({ subject: `RECOVERED: ${target.name}`, message: `${target.url} is responding again at ${at}.` });
    }
    state.status = 'up';
  } else {
    state.failures += 1;
    if (state.status !== 'down' && state.failures >= FAILURES_TO_OPEN) {
      state.status = 'down';
      state.incidents = [{ start: at, end: null, cause: result.error }, ...state.incidents].slice(0, MAX_INCIDENTS);
      alerts.push({ subject: `DOWN: ${target.name}`, message: `${target.url} failed ${state.failures} checks in a row. Last error: ${result.error}` });
    }
  }

  const days = state.certDaysLeft;
  if (days !== null && days < CERT_WARNING_DAYS) {
    if (!state.certWarned) {
      const expiry = days < 0 ? 'has expired' : `expires in ${days} days`;
      alerts.push({ subject: `CERTIFICATE: ${target.name}`, message: `The TLS certificate for ${target.url} ${expiry}.` });
      state.certWarned = true;
    }
  } else {
    state.certWarned = false;
  }

  return { state, alerts };
}

/** Availability and error budget over the daily rollups. */
export function sloSummary(days, objective) {
  const checks = days.reduce((n, d) => n + d.checks, 0);
  const failures = days.reduce((n, d) => n + d.failures, 0);
  const successes = checks - failures;
  const latency = days.reduce((n, d) => n + d.latencySum, 0);
  const allowed = checks * (1 - objective);
  return {
    checks,
    availability: checks ? successes / checks : null,
    avgLatencyMs: successes ? Math.round(latency / successes) : null,
    // 1 means untouched, 0 means spent, negative means the objective is being missed
    errorBudgetRemaining: checks ? 1 - failures / allowed : null,
  };
}

export async function run({ targets, objective, store, probe, notify, publish, log = () => {}, now = new Date() }) {
  const since = dayOf(new Date(now.getTime() - (WINDOW_DAYS - 1) * 86_400_000));
  const errors = [];

  async function check(target) {
    const result = await probe(target);
    log({ event: 'check', target: target.id, ok: result.ok, ms: result.ms, error: result.error, detail: result.detail, certDaysLeft: result.certDaysLeft });
    const { state, alerts } = transition(await store.getState(target.id), result, target, now);

    await store.bumpDay(target.id, dayOf(now), result);
    // An alert that cannot be sent is kept with the state and tried again on the next run.
    // The incident is still recorded, even if the site recovers before the alert gets through.
    const unsent = [];
    for (const alert of [...(state.pending ?? []), ...alerts]) {
      try {
        await notify(alert);
      } catch (error) {
        unsent.push(alert);
        errors.push(`${target.id}: alert not sent: ${error.message}`);
      }
    }
    state.pending = unsent.slice(-MAX_PENDING_ALERTS);
    await store.putState(target.id, state);

    const slo = sloSummary(await store.getDays(target.id, since), objective);
    return {
      id: target.id,
      name: target.name,
      url: target.url,
      status: state.status,
      lastCheck: state.lastCheck,
      certDaysLeft: state.certDaysLeft,
      recent: state.recent,
      incidents: state.incidents.map(({ start, end }) => ({ start, end })), // causes stay private
      ...slo,
    };
  }

  // One target that cannot be processed must not stop the others from being checked and published
  const settled = await Promise.allSettled(targets.map(check));
  const report = settled.map((outcome, i) => {
    if (outcome.status === 'fulfilled') return outcome.value;
    const { id, name, url } = targets[i];
    errors.push(`${id}: ${outcome.reason.message}`);
    return { id, name, url, status: 'unknown', lastCheck: null, certDaysLeft: null, recent: [], incidents: [], ...sloSummary([], objective) };
  });

  const status = { generatedAt: now.toISOString(), objective, windowDays: WINDOW_DAYS, targets: report };
  await publish(status);
  // Fail the invocation so the error alarm sees it, but only after everything else is done
  if (errors.length) throw new Error(errors.join('; '));
  return status;
}
