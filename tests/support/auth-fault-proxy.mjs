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
 *   DELETE /__faults                                                          disarm all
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
      const { email, scope, endpoint } = JSON.parse(await readBody(req));
      faults.add(`${email}|${endpoint === 'user' ? 'user' : scope}`);
    } else if (req.method === 'DELETE') faults.clear();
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
  req.pipe(forward);
});

server.listen(Number(port), '127.0.0.1');
