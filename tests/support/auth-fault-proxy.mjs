/**
 * Test-only fault injector between the app under test and the LOCAL Supabase stack. It forwards
 * every request unchanged, except sign-out calls (`/auth/v1/logout`, per scope) and session
 * validation calls (`GET /auth/v1/user`) that a test has asked to fail for one fictional user
 * (matched by the email claim in the bearer token). This lets browser tests exercise real provider
 * failures without any hook in application code.
 *
 *   node tests/support/auth-fault-proxy.mjs <listen-port> <local-supabase-url>
 *   POST   /__faults  {"email":"x@example.test","scope":"local|global|others"}  fail a sign-out
 *   POST   /__faults  {"email":"x@example.test","endpoint":"user"}            fail validation
 *   POST   /__faults  {"refresh_token":"…","status":409|400}                 fail that refresh
 *   POST   /__faults  {"refresh_token":"…","mode":"hold"}           that refresh never answers
 *   POST   /__faults  {"refresh_token":"…","mode":"withhold-once"}  forward the next refresh to
 *                     Auth (which may rotate the token), drop Auth's answer, never respond; then
 *                     forward normally (an interrupted refresh whose outcome the app cannot know)
 *   GET    /__faults?refresh_token=…                       {"count": refresh requests seen}
 *   DELETE /__faults                                       disarm all sign-out/validation faults
 *   DELETE /__faults?refresh_token=…                       disarm that refresh fault
 *
 * A refresh fault answers like Auth's same-session contention (409 `conflict`), or (400) with a
 * refusal code the app does not recognize, for one refresh token, so tests can show that a transient refresh failure never signs anyone out.
 *
 * Loopback only: refuses a non-local target and listens on 127.0.0.1.
 */
import http from 'node:http';

const [port, target] = process.argv.slice(2);
const upstream = new URL(target ?? '');
if (!/^(127\.0\.0\.1|localhost)$/.test(upstream.hostname) || upstream.protocol !== 'http:')
  throw new Error('The fault proxy only forwards to a local Supabase stack');

/** Armed failures: `${email}|${scope}` or `${email}|user`. Each fails until disarmed. */
const faults = new Set();
/** Armed refresh failures: refresh token → HTTP status, 'hold' or 'withhold-once'. */
const refreshFaults = new Map();
/** Refresh requests seen per refresh token (only while any refresh fault is armed). */
const refreshCounts = new Map();

function emailFrom(authorization) {
  const token = /^Bearer (.+)$/.exec(authorization ?? '')?.[1];
  if (!token) return '';
  try {
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).email ?? '';
  } catch {
    return '';
  }
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://127.0.0.1');
  if (url.pathname === '/__faults') {
    if (req.method === 'POST') {
      const {
        email,
        scope,
        endpoint,
        refresh_token: token,
        status,
        mode,
      } = JSON.parse(await readBody(req));
      if (token) {
        refreshCounts.set(token, 0);
        refreshFaults.set(
          token,
          ['hold', 'withhold-once'].includes(mode)
            ? mode
            : [409, 400].includes(status)
              ? status
              : 500,
        );
      } else faults.add(`${email}|${endpoint === 'user' ? 'user' : scope}`);
    } else if (req.method === 'GET') {
      const token = url.searchParams.get('refresh_token') ?? '';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ count: refreshCounts.get(token) ?? 0 }));
      return;
    } else if (req.method === 'DELETE') {
      // A refresh fault is disarmed only by its own token, so tests running in parallel
      // (whose cleanup disarms every sign-out fault) cannot disarm it mid-test.
      const token = url.searchParams.get('refresh_token');
      if (token) refreshFaults.delete(token);
      else faults.clear();
    }
    res.writeHead(204).end();
    return;
  }
  if (
    url.pathname === '/auth/v1/user' &&
    req.method === 'GET' &&
    faults.has(`${emailFrom(req.headers.authorization)}|user`)
  ) {
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ code: 'unexpected_failure', message: 'Injected test failure' }));
    return;
  }
  if (url.pathname === '/auth/v1/logout') {
    const scope = url.searchParams.get('scope') ?? 'global';
    if (faults.has(`${emailFrom(req.headers.authorization)}|${scope}`)) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ code: 'unexpected_failure', message: 'Injected test failure' }));
      return;
    }
  }
  let body = null;
  if (
    url.pathname === '/auth/v1/token' &&
    url.searchParams.get('grant_type') === 'refresh_token' &&
    refreshFaults.size
  ) {
    body = await readBody(req);
    let token = '';
    try {
      token = JSON.parse(body).refresh_token ?? '';
    } catch {}
    if (refreshCounts.has(token)) refreshCounts.set(token, refreshCounts.get(token) + 1);
    const status = refreshFaults.get(token);
    if (status === 'hold') {
      // Never answers; the app's own budget must give up. Dropped when the app aborts.
      req.on('close', () => res.destroy());
      return;
    }
    if (status === 'withhold-once') {
      refreshFaults.delete(token);
      const sent = http.request({
        hostname: upstream.hostname,
        port: upstream.port,
        path: req.url,
        method: req.method,
        headers: { ...req.headers, host: upstream.host },
      });
      // Auth processes the refresh (and may rotate the token); its answer is discarded.
      sent.on('response', (up) => up.resume());
      sent.on('error', () => {});
      sent.end(body);
      req.on('close', () => res.destroy());
      return;
    }
    if (status) {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify(
          status === 409
            ? {
                code: 'conflict',
                message: 'Too many concurrent token refresh requests on the same session',
              }
            : status === 400
              ? // A refusal in local Auth's shape, with a code the app does not recognize.
                { code: 400, error_code: 'injected_unrecognized_code', msg: 'Injected refusal' }
              : { code: 'unexpected_failure', message: 'Injected test failure' },
        ),
      );
      return;
    }
  }
  const forward = http.request(
    {
      hostname: upstream.hostname,
      port: upstream.port,
      path: req.url,
      method: req.method,
      headers: { ...req.headers, host: upstream.host },
    },
    (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    },
  );
  forward.on('error', () => res.writeHead(502).end());
  if (body !== null) forward.end(body);
  else req.pipe(forward);
});

server.listen(Number(port), '127.0.0.1');
