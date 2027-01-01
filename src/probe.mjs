import tls from 'node:tls';

const TIMEOUT_MS = 10_000;

/** Days until the server certificate expires (negative once expired), or null if it cannot be read. */
export function certDaysLeft(url, now = Date.now()) {
  const { hostname, port, protocol } = new URL(url);
  if (protocol !== 'https:') return Promise.resolve(null);
  return new Promise((resolve) => {
    const socket = tls.connect({ host: hostname, port: port || 443, servername: hostname, timeout: TIMEOUT_MS,
      // This socket only reads the dates, including those of a certificate that fails verification.
      // No data is sent over it. The HTTP check below still verifies the certificate.
      rejectUnauthorized: false }, () => {
      const { valid_to: validTo } = socket.getPeerCertificate();
      socket.end();
      resolve(validTo ? Math.floor((Date.parse(validTo) - now) / 86_400_000) : null);
    });
    const giveUp = () => { socket.destroy(); resolve(null); };
    socket.on('error', giveUp);
    socket.on('timeout', giveUp);
  });
}

/** One HTTP check: status 200 and, when configured, expected text in the body. */
export async function probe(target, { fetchImpl = fetch, certImpl = certDaysLeft } = {}) {
  const started = performance.now();
  let error = null;
  let detail;
  try {
    const response = await fetchImpl(target.url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'user-agent': 'pulse-monitor' },
    });
    const body = await response.text();
    if (response.status !== 200) error = `HTTP ${response.status}`;
    else if (target.expect && !body.includes(target.expect)) error = 'expected text not found';
  } catch (cause) {
    error = cause.name === 'TimeoutError' ? 'timed out' : 'connection failed';
    detail = cause.cause?.code ?? cause.code; // for the logs, for example ENOTFOUND or CERT_HAS_EXPIRED
  }
  const ms = Math.round(performance.now() - started);
  return { ok: error === null, ms, error, detail, certDaysLeft: await certImpl(target.url) };
}
