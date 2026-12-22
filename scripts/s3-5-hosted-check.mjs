// S3.5 hosted acceptance probe for `wealth-advisor-dev` only (docs/specs/S3_5_HOSTED_ACCEPTANCE.md).
// Runs on the founder's machine. Secrets come only from environment variables and are never
// printed, logged or passed on a command line. No dependencies: Node's fetch, plus `psql` for the
// database checks (libpq reads PGHOST, PGPORT, PGUSER, PGPASSWORD and PGDATABASE itself).
//
//   node scripts/s3-5-hosted-check.mjs prereq   read-only: Track A checks; changes nothing
//   node scripts/s3-5-hosted-check.mjs verify   after B1 and B3: creates and then deletes
//                                               fictional @example.test users; checks the
//                                               deadline (H3) through the real Data API, the
//                                               rollback evidence, Data API denial and every
//                                               revocation path (#77)
//
// Environment:
//   HOSTED_SUPABASE_URL      https://lqgvwkdytwzvntryhnpk.supabase.co (anything else is refused)
//   HOSTED_PUBLISHABLE_KEY   the project's publishable key
//   HOSTED_SECRET_KEY        verify only: the project's secret key (sb_secret_…)
//   PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE
//                            the "Session pooler" connection (not the Transaction pooler: the
//                            deadline probe needs transactions held open across requests)
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const REF = 'lqgvwkdytwzvntryhnpk'; // wealth-advisor-dev; the only project this may touch
const API = process.env.HOSTED_SUPABASE_URL;
const PUBLISHABLE = process.env.HOSTED_PUBLISHABLE_KEY;
const SECRET = process.env.HOSTED_SECRET_KEY;
const phase = process.argv[2];

const refuse = (why) => {
  console.error(`refused: ${why}`);
  process.exit(2);
};
if (!['prereq', 'verify'].includes(phase)) refuse('usage: s3-5-hosted-check.mjs prereq|verify');
if (API !== `https://${REF}.supabase.co`) refuse(`HOSTED_SUPABASE_URL must be the dev project`);
if (!PUBLISHABLE) refuse('HOSTED_PUBLISHABLE_KEY is not set');
if (!`${process.env.PGHOST ?? ''} ${process.env.PGUSER ?? ''}`.includes(REF))
  refuse('PGHOST or PGUSER must name the dev project (Session pooler connection)');
if (phase === 'verify' && !SECRET) refuse('HOSTED_SECRET_KEY is required for verify');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fetch = (url, init = {}) =>
  globalThis.fetch(url, { signal: AbortSignal.timeout(20000), ...init });
let failures = 0;
let count = 0;
const check = (name, actual, expected) => {
  count += 1;
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log(
    `${ok ? 'ok' : 'not ok'} ${count} - ${name}${ok ? '' : ` (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`}`,
  );
};
const record = (name, value) => console.log(`# ${name}: ${value}`);

// ---------- database (psql; credentials only from libpq's environment variables)
const sql = (text) => {
  const r = spawnSync('psql', ['-qAt', '-v', 'ON_ERROR_STOP=1'], {
    input: text,
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, PGAPPNAME: 's35_check' },
  });
  if (r.status !== 0) throw new Error(`psql failed: ${(r.stderr ?? '').split('\n')[0]}`);
  return r.stdout.trim();
};

/** A database session that keeps a transaction open (for the deadline probe). */
class HeldSession {
  constructor() {
    this.buffer = '';
    this.marks = 0;
    this.process = spawn('psql', ['-qAt'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PGAPPNAME: 's35_holder' },
    });
    this.process.stdout.on('data', (d) => (this.buffer += d));
    this.process.stderr.on('data', (d) => (this.buffer += d));
  }
  async run(text, timeoutMs = 20000) {
    const mark = `__mark_${++this.marks}__`;
    this.process.stdin.write(`${text}\n\\echo ${mark}\n`);
    const deadline = Date.now() + timeoutMs;
    while (!this.buffer.includes(mark)) {
      if (Date.now() > deadline) throw new Error('held session timed out');
      await sleep(20);
    }
    const [out, rest] = this.buffer.split(mark);
    this.buffer = rest.replace(/^\r?\n/, '');
    return out.trim();
  }
  close() {
    this.process.stdin.end('rollback;\n\\q\n');
  }
}

// ---------- Auth and Data API over HTTP
const json = { 'Content-Type': 'application/json', Accept: 'application/json' };
const server = { apikey: SECRET, Authorization: `Bearer ${SECRET}` };
const claims = (token) =>
  JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
const PASSWORD = `Fictional-${Math.random().toString(36).slice(2)}-Aa1!`;
const users = [];

async function dataApi(path, headers, body) {
  const r = await fetch(`${API}/rest/v1/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { ...json, ...headers },
    body: body && JSON.stringify(body),
  });
  const payload = await r.json().catch(() => null);
  return { status: r.status, code: payload?.code, payload };
}
async function createUser(tag) {
  const email = `s35-${tag}-${Date.now()}@example.test`;
  const r = await fetch(`${API}/auth/v1/admin/users`, {
    method: 'POST',
    headers: { ...json, ...server },
    body: JSON.stringify({ email, password: PASSWORD, email_confirm: true }),
  });
  if (!r.ok) throw new Error(`could not create a fictional user (${r.status})`);
  const user = { id: (await r.json()).id, email };
  users.push(user);
  return user;
}
async function signIn(user, password = PASSWORD) {
  const r = await fetch(`${API}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { ...json, apikey: PUBLISHABLE },
    body: JSON.stringify({ email: user.email, password }),
  });
  if (!r.ok) throw new Error(`fictional sign-in failed (${r.status})`);
  const body = await r.json();
  return {
    access: body.access_token,
    user: user.id,
    session: claims(body.access_token).session_id,
  };
}
const admin = (u, method, body) =>
  fetch(`${API}/auth/v1/admin/users/${u.id}`, {
    method,
    headers: { ...json, ...server },
    body: body && JSON.stringify(body),
  }).then((r) => r.status);
const signOut = (s, scope) =>
  fetch(`${API}/auth/v1/logout?scope=${scope}`, {
    method: 'POST',
    headers: { ...json, apikey: PUBLISHABLE, Authorization: `Bearer ${s.access}` },
  }).then((r) => r.status);
async function getStatus(s) {
  const r = await dataApi('rpc/get_financial_profile', server, {
    p_user_id: s.user,
    p_session_id: s.session,
  });
  return r.status === 200 ? r.payload[0].status : `HTTP ${r.status} ${r.code}`;
}
async function cleanup() {
  for (const u of users) await admin(u, 'DELETE').catch(() => {});
  sql(
    `select count(pg_terminate_backend(pid)) from pg_stat_activity where application_name = 's35_holder';`,
  );
}

// ---------- prereq: read-only (Track A)
async function prereq() {
  const migrations = sql(
    "select string_agg(version, ' ' order by version) from supabase_migrations.schema_migrations;",
  );
  record('A1 applied migrations', migrations || 'none');
  record('A9 server version', sql('show server_version;'));
  record('A4 synchronous_standby_names', sql('show synchronous_standby_names;') || '(empty)');
  record('A4 synchronous_commit', sql('show synchronous_commit;'));
  check(
    'A4 (H3): no synchronous standby is configured',
    sql('show synchronous_standby_names;'),
    '',
  );
  check(
    'A7: the auth columns S3.2a depends on exist (7 of 7)',
    sql(`select count(*) from information_schema.columns where table_schema = 'auth' and (
      (table_name = 'users' and column_name in ('id','deleted_at','banned_until','is_anonymous')) or
      (table_name = 'sessions' and column_name in ('id','user_id','not_after')));`),
    '7',
  );
  check(
    'A8: the function owner (postgres) can lock auth.users and auth.sessions',
    sql(
      `select has_table_privilege('postgres','auth.users','UPDATE') and has_table_privilege('postgres','auth.sessions','UPDATE');`,
    ),
    't',
  );
  record(
    'A5 service_role settings',
    sql(
      `select coalesce(array_to_string(rolconfig, ','), '(none)') from pg_roles where rolname = 'service_role';`,
    ),
  );
  record(
    'A5 extensions that could call the database on a schedule',
    sql(
      `select coalesce(string_agg(extname, ','), '(none)') from pg_extension where extname in ('pg_cron','pg_net');`,
    ),
  );
  const jwks = await fetch(`${API}/auth/v1/.well-known/jwks.json`)
    .then((r) => r.json())
    .catch(() => null);
  const algs = (jwks?.keys ?? []).map((k) => `${k.alg ?? '?'}/${k.kty ?? '?'}`).join(',');
  record('A2 (H1) JWT signing keys', algs || 'none listed (legacy HS256 secret)');
  const anon = await dataApi('financial_profiles?select=user_id', { apikey: PUBLISHABLE });
  check(
    'Data API: an anonymous visitor cannot read profiles',
    `${anon.status} ${anon.code}`,
    '401 42501',
  );
  record(
    'A3 (H2) PostgREST pool acquisition timeout',
    'not observable from here: record as UNVERIFIED unless the dashboard shows it',
  );
}

// ---------- verify: after B1 (migrations) and B3 (secret key)
async function verify() {
  check(
    'B1: all five migrations are applied',
    sql(
      "select count(*) from supabase_migrations.schema_migrations where version in ('20261206000000','20261210000000','20261211000000','20261216000000','20261217000000');",
    ),
    '5',
  );
  check(
    'B1: service_role carries the 2.5 s statement_timeout',
    sql(
      `select coalesce(array_to_string(rolconfig, ','), '') like '%statement_timeout=2500ms%' from pg_roles where rolname = 'service_role';`,
    ),
    't',
  );

  // Access: only the server, only through the RPCs.
  const u = await createUser('access');
  const s = await signIn(u);
  check(
    'server RPC through the Data API: an active session gets its profile',
    await getStatus(s),
    'ok',
  );
  const asUser = await dataApi('financial_profiles?select=user_id', {
    apikey: PUBLISHABLE,
    Authorization: `Bearer ${s.access}`,
  });
  check(
    'Data API: a signed-in user cannot read profiles directly',
    `${asUser.status} ${asUser.code}`,
    '403 42501',
  );
  const asServer = await dataApi('financial_profiles?select=user_id', server);
  check(
    'Data API: the server key cannot read the table directly',
    `${asServer.status} ${asServer.code}`,
    '403 42501',
  );
  const userRpc = await dataApi(
    'rpc/get_financial_profile',
    { apikey: PUBLISHABLE, Authorization: `Bearer ${s.access}` },
    { p_user_id: s.user, p_session_id: s.session },
  );
  check(
    'Data API: a signed-in user cannot call the profile RPC',
    `${userRpc.status} ${userRpc.code}`,
    '403 42501',
  );
  const other = await signIn(await createUser('access-other'));
  check(
    'server RPC: a session never authorizes another user',
    await getStatus({ ...s, user: other.user }),
    'session_inactive',
  );

  // H3 and rollback evidence, through the real Data API path the route uses (one RPC request
  // with the secret key). Each candidate code is triggered and the row is shown unchanged.
  const evidence = JSON.parse(readFileSync('src/lib/supabase/rollback-evidence.json', 'utf8'));
  const EMPTY = JSON.parse(sql('select public.financial_profiles_empty_state()::text;'));
  const generation = sql(
    `select generation from public.financial_profiles where user_id = '${u.id}';`,
  );
  const row = () =>
    sql(
      `select generation || ' ' || revision || ' ' || md5(state::text) from public.financial_profiles where user_id = '${u.id}';`,
    );
  const before = row();
  const save = async (extra = {}) => {
    const started = Date.now();
    const r = await dataApi('rpc/save_financial_profile', server, {
      p_user_id: s.user,
      p_session_id: s.session,
      p_generation: generation,
      p_expected_revision: 1,
      p_state: EMPTY,
      ...extra,
    });
    return { ...r, ms: Date.now() - started };
  };
  const reproduced = [];
  const expectCode = (code, r) => {
    check(
      `rollback evidence ${code}: HTTP ${evidence[code]} with code ${code}`,
      `${r.status} ${r.code}`,
      `${evidence[code]} ${code}`,
    );
    check(`rollback evidence ${code}: the profile row is unchanged`, row(), before);
    if (r.status === evidence[code] && r.code === code) reproduced.push(code);
  };
  expectCode('22023', await save({ p_generation: null }));
  expectCode('22P02', await save({ p_generation: 'not-a-uuid' }));
  expectCode('23514', await save({ p_state: { ...EMPTY, schemaVersion: 2 } }));
  {
    const held = new HeldSession();
    await held.run(
      `begin; select 1 from public.financial_profiles where user_id = '${u.id}' for update;`,
    );
    const r = await save();
    await held.run('rollback;');
    held.close();
    expectCode('55P03', r);
    record('55P03 answered after (ms)', r.ms);
  }
  {
    // H3: two lock waits, each under the 2 s lock_timeout, together past the 2.5 s deadline. Only
    // the role-level statement_timeout on the Data API's own connections can stop it at ~2.5 s.
    const holdUser = new HeldSession();
    const holdRow = new HeldSession();
    await holdUser.run(`begin; select 1 from auth.users where id = '${u.id}' for update;`);
    await holdRow.run(
      `begin; select 1 from public.financial_profiles where user_id = '${u.id}' for update;`,
    );
    const pending = save();
    await sleep(1500);
    await holdUser.run('rollback;');
    const r = await pending;
    await holdRow.run('rollback;');
    holdUser.close();
    holdRow.close();
    expectCode('57014', r);
    record('H3 57014 answered after (ms)', r.ms);
    check(
      'H3: the Data API call was cancelled at about 2.5 s (2.4–3.5 s)',
      r.ms >= 2400 && r.ms < 3500,
      true,
    );
  }
  check(
    'rollback evidence: every allow-listed code was reproduced',
    JSON.stringify(reproduced.sort()),
    JSON.stringify(Object.keys(evidence).sort()),
  );

  // #77 hosted: every revocation path of the hosted Auth server refuses the session.
  {
    const r = await createUser('revocation');
    const a = await signIn(r);
    const b = await signIn(r);
    check('local sign-out', await signOut(a, 'local'), 204);
    check(
      'after local sign-out that session is refused, the other works',
      `${await getStatus(a)} ${await getStatus(b)}`,
      'session_inactive ok',
    );
    const c = await signIn(r);
    check('sign-out of other sessions', await signOut(b, 'others'), 204);
    check(
      'after "others" sign-out only the current session works',
      `${await getStatus(b)} ${await getStatus(c)}`,
      'ok session_inactive',
    );
    check(
      'an administrator password change',
      await admin(r, 'PUT', { password: `${PASSWORD}-admin` }),
      200,
    );
    check(
      'an administrator password change ends every session',
      await getStatus(b),
      'session_inactive',
    );
  }
  {
    const r = await createUser('ban');
    const a = await signIn(r);
    check('ban', await admin(r, 'PUT', { ban_duration: '24h' }), 200);
    check('a banned account is refused', await getStatus(a), 'session_inactive');
    check('lifting the ban', await admin(r, 'PUT', { ban_duration: 'none' }), 200);
    const b = await signIn(r);
    check('global sign-out', await signOut(b, 'global'), 204);
    check(
      'global sign-out refuses every session',
      `${await getStatus(a)} ${await getStatus(b)}`,
      'session_inactive session_inactive',
    );
  }
  {
    const r = await createUser('deletion');
    const a = await signIn(r);
    await getStatus(a);
    check('account deletion', await admin(r, 'DELETE'), 200);
    users.splice(users.indexOf(r), 1);
    check('after account deletion the session is refused', await getStatus(a), 'session_inactive');
    check(
      'and no profile is recreated',
      sql(`select count(*) from public.financial_profiles where user_id = '${r.id}';`),
      '0',
    );
  }
}

for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => cleanup().finally(() => process.exit(1)));
try {
  if (phase === 'prereq') await prereq();
  else await verify();
} catch (e) {
  failures += 1;
  console.log(`not ok - stopped: ${e.message}`);
} finally {
  if (phase === 'verify') await cleanup();
}
console.log(`# ${count} checks, ${failures} failed`);
process.exit(failures ? 1 : 0);
