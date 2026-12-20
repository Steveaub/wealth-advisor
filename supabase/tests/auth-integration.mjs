// Local Supabase Auth integration for server-only financial profiles (S3.2a). Uses the real Auth
// server (GoTrue), the Data API (PostgREST) and the database of `npx supabase start`, with
// fictional users only. No dependencies: Node's fetch plus `docker exec psql`. Never prints a
// token or key. Usage: node supabase/tests/auth-integration.mjs (from the repository root).
//
// Covers: direct Data API access denied for anon, signed-in users and the server key; only the
// three RPCs callable; every revocation path of the real Auth server refusing the session; and
// operation-first races in which the real Auth server's own statement waits (proven with
// pg_blocking_pids) until the profile operation commits.
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

const DB = process.env.SUPABASE_DB_CONTAINER ?? 'supabase_db_wealth-advisor';
const env = Object.fromEntries(
  execFileSync('npx supabase status -o env', {
    shell: true,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
    .split('\n')
    .map((line) => line.match(/^([A-Z_]+)="?(.*?)"?$/))
    .filter(Boolean)
    .map((m) => [m[1], m[2]]),
);
const API = env.API_URL;
const PUBLISHABLE = env.PUBLISHABLE_KEY || env.ANON_KEY;
const SERVER_KEY = env.SERVICE_ROLE_KEY;
if (!API || !PUBLISHABLE || !SERVER_KEY)
  throw new Error('Local Supabase keys not found: run `npx supabase start` first.');
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(API))
  throw new Error('Refusing to run against a non-local URL.');

const PASSWORD = `Fictional-${Math.random().toString(36).slice(2)}-Aa1!`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Every HTTP call is bounded, so a stuck request fails the run instead of hanging it.
const fetch = (url, init = {}) =>
  globalThis.fetch(url, { signal: AbortSignal.timeout(20000), ...init });
let failures = 0;
let count = 0;
const check = (name, actual, expected) => {
  count += 1;
  if (actual === expected) console.log(`ok ${count} - ${name}`);
  else {
    failures += 1;
    console.log(
      `not ok ${count} - ${name} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`,
    );
  }
};

// ---------- database
const sql = (text) =>
  execFileSync(
    'docker',
    [
      'exec',
      '-i',
      '-e',
      'PGAPPNAME=auth_it_control',
      DB,
      'psql',
      '-U',
      'postgres',
      '-d',
      'postgres',
      '-qAt',
      '-v',
      'ON_ERROR_STOP=1',
    ],
    {
      input: text,
      encoding: 'utf8',
      timeout: 30000,
    },
  ).trim();

/** A held database session (the profile operation that keeps its transaction open). */
class HeldSession {
  constructor() {
    this.buffer = '';
    this.marks = 0;
    this.process = spawn(
      'docker',
      [
        'exec',
        '-i',
        '-e',
        'PGAPPNAME=auth_it_holder',
        DB,
        'psql',
        '-U',
        'postgres',
        '-d',
        'postgres',
        '-qAt',
      ],
      {
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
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
    this.process.stdin.end('\\q\n');
  }
}

/** Waits (bounded) until an Auth server backend is blocked by the given backend's locks. */
async function authBlockedBy(pid, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const row =
      sql(`select left(regexp_replace(a.query, '\\s+', ' ', 'g'), 60) from pg_stat_activity a
                      where a.usename = 'supabase_auth_admin' and ${pid} = any (pg_blocking_pids(a.pid)) limit 1;`);
    if (row) return row;
    await sleep(25);
  }
  return null;
}

// ---------- Auth and Data API over HTTP
const json = { 'Content-Type': 'application/json' };
const adminHeaders = { ...json, apikey: SERVER_KEY, Authorization: `Bearer ${SERVER_KEY}` };
const claims = (token) =>
  JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
const users = [];

async function createUser(tag) {
  const email = `auth-it-${tag}-${Date.now()}@example.test`;
  const r = await fetch(`${API}/auth/v1/admin/users`, {
    method: 'POST',
    headers: adminHeaders,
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
    refresh: body.refresh_token,
    user: user.id,
    session: claims(body.access_token).session_id,
  };
}
const auth = {
  signOut: (s, scope = 'local') =>
    fetch(`${API}/auth/v1/logout?scope=${scope}`, {
      method: 'POST',
      headers: { ...json, apikey: PUBLISHABLE, Authorization: `Bearer ${s.access}` },
    }).then((r) => r.status),
  refresh: (s) =>
    fetch(`${API}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST',
      headers: { ...json, apikey: PUBLISHABLE },
      body: JSON.stringify({ refresh_token: s.refresh }),
    }).then((r) => r.status),
  changeOwnPassword: (s) =>
    fetch(`${API}/auth/v1/user`, {
      method: 'PUT',
      headers: { ...json, apikey: PUBLISHABLE, Authorization: `Bearer ${s.access}` },
      body: JSON.stringify({ password: `${PASSWORD}-own` }),
    }).then((r) => r.status),
  adminPassword: (u) =>
    fetch(`${API}/auth/v1/admin/users/${u.id}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ password: `${PASSWORD}-admin` }),
    }).then((r) => r.status),
  ban: (u, duration = '24h') =>
    fetch(`${API}/auth/v1/admin/users/${u.id}`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ ban_duration: duration }),
    }).then((r) => r.status),
  deleteUser: (u) =>
    fetch(`${API}/auth/v1/admin/users/${u.id}`, { method: 'DELETE', headers: adminHeaders }).then(
      (r) => r.status,
    ),
};
/** Data API request; returns `HTTP <status> <code or row count>`. */
async function dataApi(path, headers, body) {
  const r = await fetch(`${API}/rest/v1/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { ...json, ...headers },
    body: body && JSON.stringify(body),
  });
  const payload = await r.json().catch(() => null);
  if (r.ok) return { status: r.status, payload };
  return { status: r.status, code: payload?.code };
}
/** The server's call: RPC with the server key, identity from the verified token's claims. */
async function rpc(name, s, extra = {}) {
  const r = await dataApi(
    `rpc/${name}`,
    { apikey: SERVER_KEY, Authorization: `Bearer ${SERVER_KEY}` },
    { p_user_id: s.user, p_session_id: s.session, ...extra },
  );
  if (r.status !== 200) return `HTTP ${r.status} ${r.code}`;
  return r.payload[0].status;
}
const getStatus = (s) => rpc('get_financial_profile', s);
const profileRow = (userId) =>
  sql(
    `select coalesce((select generation || ' ' || revision from public.financial_profiles where user_id = '${userId}'), 'none');`,
  ).split(' ');

// ---------- cleanup, also on interruption
function endHeldSessions() {
  sql(
    `select count(pg_terminate_backend(pid)) from pg_stat_activity where application_name = 'auth_it_holder';`,
  );
}
/** Removes fictional users left behind by this or an interrupted earlier run (local database only). */
function removeLeftoverUsers() {
  sql(`delete from auth.users where email like 'auth-it-%@example.test';`);
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    endHeldSessions();
    removeLeftoverUsers();
    process.exit(1);
  });
}

// ---------- tests
try {
  // Direct access is denied; only the three RPCs are callable, and only by the server.
  {
    const u = await createUser('access');
    const s = await signIn(u);
    check('server RPC: an active session gets its profile', await getStatus(s), 'ok');
    const userToken = { apikey: PUBLISHABLE, Authorization: `Bearer ${s.access}` };
    const asUser = await dataApi('financial_profiles?select=user_id', userToken);
    check(
      'Data API: a signed-in user cannot read profiles directly',
      `${asUser.status} ${asUser.code}`,
      '403 42501',
    );
    const asAnon = await dataApi('financial_profiles?select=user_id', { apikey: PUBLISHABLE });
    check(
      'Data API: an anonymous visitor cannot read profiles',
      `${asAnon.status} ${asAnon.code}`,
      '401 42501',
    );
    const asServer = await dataApi('financial_profiles?select=user_id', {
      apikey: SERVER_KEY,
      Authorization: `Bearer ${SERVER_KEY}`,
    });
    check(
      'Data API: even the server key cannot read the table directly',
      `${asServer.status} ${asServer.code}`,
      '403 42501',
    );
    const userRpc = await dataApi('rpc/get_financial_profile', userToken, {
      p_user_id: s.user,
      p_session_id: s.session,
    });
    check(
      'Data API: a signed-in user cannot call the profile RPC',
      `${userRpc.status} ${userRpc.code}`,
      '403 42501',
    );
    const helper = await dataApi(
      'rpc/financial_profile_authorize',
      { apikey: SERVER_KEY, Authorization: `Bearer ${SERVER_KEY}` },
      { p_user_id: s.user, p_session_id: s.session },
    );
    check(
      'Data API: the server key cannot call the authorization helper',
      `${helper.status} ${helper.code}`,
      '403 42501',
    );
    const oldEnsure = await dataApi(
      'rpc/ensure_financial_profile',
      { apikey: SERVER_KEY, Authorization: `Bearer ${SERVER_KEY}` },
      { p_user_id: s.user },
    );
    check('Data API: the obsolete ensure RPC no longer exists', oldEnsure.status, 404);
    const other = await signIn(await createUser('access-other'));
    check(
      'server RPC: a session never authorizes a different user id',
      await getStatus({ ...s, user: other.user }),
      'session_inactive',
    );
    check(
      "server RPC: the other account's session never authorizes this user",
      await getStatus({ ...s, session: other.session }),
      'session_inactive',
    );
    const malformed = await dataApi(
      'rpc/get_financial_profile',
      { apikey: SERVER_KEY, Authorization: `Bearer ${SERVER_KEY}` },
      { p_user_id: s.user, p_session_id: 'not-a-uuid' },
    );
    check(
      'server RPC: a malformed session id is rejected, not authorized',
      `${malformed.status} ${malformed.code}`,
      '400 22P02',
    );
  }

  // Every revocation path of the real Auth server refuses the session before its token expires.
  {
    const u = await createUser('revocation');
    const a = await signIn(u);
    const b = await signIn(u);
    check(
      'two sessions of one account are active',
      `${await getStatus(a)} ${await getStatus(b)}`,
      'ok ok',
    );
    check('local sign-out succeeds', await auth.signOut(a), 204);
    check(
      'after local sign-out that session is refused, the other works',
      `${await getStatus(a)} ${await getStatus(b)}`,
      'session_inactive ok',
    );
    const c = await signIn(u);
    check('sign-out of other sessions succeeds', await auth.signOut(b, 'others'), 204);
    check(
      'after "others" sign-out only the current session works',
      `${await getStatus(b)} ${await getStatus(c)}`,
      'ok session_inactive',
    );
    const d = await signIn(u);
    check('the account changes its own password', await auth.changeOwnPassword(b), 200);
    check(
      'a password change ends the other sessions and keeps the current one',
      `${await getStatus(b)} ${await getStatus(d)}`,
      'ok session_inactive',
    );
    check('an administrator changes the password', await auth.adminPassword(u), 200);
    check(
      'an administrator password change ends every session',
      await getStatus(b),
      'session_inactive',
    );
  }
  {
    const u = await createUser('ban');
    const a = await signIn(u);
    check('ban succeeds', await auth.ban(u), 200);
    check(
      'a banned account is refused even though its session row remains',
      await getStatus(a),
      'session_inactive',
    );
    check('lifting the ban succeeds', await auth.ban(u, 'none'), 200);
    check('after the ban is lifted the session works again', await getStatus(a), 'ok');
    const b = await signIn(u);
    check('global sign-out succeeds', await auth.signOut(b, 'global'), 204);
    check(
      'global sign-out refuses every session',
      `${await getStatus(a)} ${await getStatus(b)}`,
      'session_inactive session_inactive',
    );
  }
  {
    const u = await createUser('deletion');
    const a = await signIn(u);
    await getStatus(a);
    check('account deletion succeeds', await auth.deleteUser(u), 200);
    check('after account deletion the session is refused', await getStatus(a), 'session_inactive');
    check('and no profile is recreated', profileRow(u.id)[0], 'none');
  }

  // Operation first, real Auth action second: the Auth server's statement waits for the commit.
  const races = [
    [
      'initialization',
      'sign-out',
      (s) => `select status from public.get_financial_profile('${s.user}', '${s.session}');`,
      (s) => auth.signOut(s),
      204,
      false,
    ],
    [
      'read',
      'sign-out',
      (s) => `select status from public.get_financial_profile('${s.user}', '${s.session}');`,
      (s) => auth.signOut(s),
      204,
      true,
    ],
    [
      'save',
      'global sign-out',
      (s, g) =>
        `select status from public.save_financial_profile('${s.user}', '${s.session}', '${g}', 1, '{"schemaVersion":1,"mode":"demo","note":"race"}');`,
      (s) => auth.signOut(s, 'global'),
      204,
      true,
    ],
    [
      'reset',
      'administrator password change',
      (s, g) =>
        `select status from public.reset_financial_profile('${s.user}', '${s.session}', '${g}');`,
      (s, u) => auth.adminPassword(u),
      200,
      true,
    ],
    [
      'save',
      'ban',
      (s, g) =>
        `select status from public.save_financial_profile('${s.user}', '${s.session}', '${g}', 1, '{"schemaVersion":1,"mode":"demo","note":"race"}');`,
      (s, u) => auth.ban(u),
      200,
      true,
    ],
    [
      'save',
      'account deletion',
      (s, g) =>
        `select status from public.save_financial_profile('${s.user}', '${s.session}', '${g}', 1, '{"schemaVersion":1,"mode":"demo","note":"race"}');`,
      (s, u) => auth.deleteUser(u),
      200,
      true,
    ],
  ];
  for (const [operation, revocation, operationSql, revoke, expectedHttp, seed] of races) {
    const u = await createUser('race');
    const s = await signIn(u);
    if (seed) await getStatus(s);
    const generation = seed ? profileRow(u.id)[0] : null;
    const held = new HeldSession();
    const pid = await held.run('select pg_backend_pid();');
    await held.run('begin; set role service_role;');
    const result = await held.run(operationSql(s, generation));
    await held.run('reset role;');
    let http = null;
    const pending = revoke(s, u).then((status) => (http = status));
    const waited = await authBlockedBy(pid);
    check(`${operation} then ${revocation}: the operation succeeded`, result, 'ok');
    check(
      `${operation} then ${revocation}: the Auth server waited for the operation (pg_blocking_pids)`,
      waited !== null,
      true,
    );
    check(
      `${operation} then ${revocation}: the Auth action had not completed before the commit`,
      http,
      null,
    );
    await held.run('commit;');
    held.close();
    await Promise.race([pending, sleep(15000)]);
    check(`${operation} then ${revocation}: the Auth action then completed`, http, expectedHttp);
    check(
      `${operation} then ${revocation}: the session is refused afterwards`,
      await getStatus(s),
      'session_inactive',
    );
  }

  // Normal Auth traffic during an in-flight save: delayed at most until it commits, never failed.
  {
    const u = await createUser('traffic');
    const s = await signIn(u);
    const other = await signIn(u);
    const third = await signIn(u);
    await getStatus(s);
    const generation = profileRow(u.id)[0];
    const held = new HeldSession();
    const pid = await held.run('select pg_backend_pid();');
    await held.run(
      `begin; set role service_role; select status from public.save_financial_profile('${s.user}', '${s.session}', '${generation}', 1, '{"schemaVersion":1,"mode":"demo"}'); reset role;`,
    );
    let refreshed = null;
    let sameRefreshed = null;
    const pendingRefresh = auth.refresh(other).then((status) => (refreshed = status));
    // A refresh of the session in use: Auth's FOR UPDATE SKIP LOCKED skips the row this save holds
    // FOR KEY SHARE and retries in Auth (up to 5 s) instead of waiting in the database.
    const pendingSameRefresh = auth.refresh(s).then((status) => (sameRefreshed = status));
    const waited = await authBlockedBy(pid);
    check(
      'a token refresh of the same account waits for the in-flight save (user row lock)',
      waited !== null,
      true,
    );
    check(
      'a sign-out of another session of the same account is not blocked',
      await auth.signOut(third),
      204,
    );
    check(
      'a refresh of the session in use has not completed while the save is open',
      sameRefreshed,
      null,
    );
    await held.run('commit;');
    held.close();
    await Promise.race([Promise.all([pendingRefresh, pendingSameRefresh]), sleep(15000)]);
    check('the delayed refresh then completed', refreshed, 200);
    check('the refresh of the session in use then completed (Auth retry loop)', sameRefreshed, 200);
    check('that session is still active after the refresh', await getStatus(s), 'ok');
  }

  // S3.2b-1 (T-D1b): the service_role deadline bounds a real Data API call made with the server
  // key. A temporary sleep function stands in for a slow RPC (the profile RPCs' own 2 s
  // lock_timeout would otherwise report 55P03 first); it is removed in the finally below.
  {
    sql(`create function public.auth_it_slow(p_seconds float8) returns text language sql as $$
           select pg_sleep(p_seconds); select current_setting('statement_timeout') $$;
         revoke all on function public.auth_it_slow(float8) from public, anon, authenticated;
         grant execute on function public.auth_it_slow(float8) to service_role;
         notify pgrst, 'reload schema';`);
    const call = async (seconds) => {
      const started = Date.now();
      const r = await dataApi(
        'rpc/auth_it_slow',
        { apikey: SERVER_KEY, Authorization: `Bearer ${SERVER_KEY}` },
        { p_seconds: seconds },
      );
      return { ...r, ms: Date.now() - started };
    };
    let quick = await call(0.05);
    for (let i = 0; i < 20 && quick.status === 404; i++) {
      await sleep(250);
      quick = await call(0.05);
    }
    check(
      'deadline: a short server call runs under the 2.5 s statement_timeout',
      quick.payload,
      '2500ms',
    );
    const slow = await call(3);
    check(
      'deadline: a 3 s server call is cancelled with 57014',
      `${slow.status} ${slow.code}`,
      '500 57014',
    );
    check(
      "deadline: it is cancelled at about 2.5 s, not the login role's 8 s",
      slow.ms >= 2400 && slow.ms < 3500,
      true,
    );
  }

  // S3.2b-2 (T-O6): evidence for the confirmed-rollback allow-list. Each candidate SQLSTATE is
  // triggered through the real Data API exactly as the route calls it (the sb_secret_ key, one
  // RPC request), and a separate connection then shows the profile row (generation, revision,
  // state) unchanged. The allow-list the app uses is read from the same file, so a code that is
  // not reproduced here cannot stay in it. 42501 (the RPCs' bookkeeping trigger) cannot be reached
  // through the route's calls at all, so it is not in the list.
  {
    const evidence = JSON.parse(readFileSync('src/lib/supabase/rollback-evidence.json', 'utf8'));
    const SECRET = env.SECRET_KEY;
    const EMPTY = JSON.parse(sql('select public.financial_profiles_empty_state()::text;'));
    const u = await createUser('evidence');
    const s = await signIn(u);
    const call = (name, args) =>
      fetch(`${API}/rest/v1/rpc/${name}`, {
        method: 'POST',
        headers: {
          ...json,
          Accept: 'application/json',
          apikey: SECRET,
          Authorization: `Bearer ${SECRET}`,
        },
        body: JSON.stringify(args),
      }).then(async (r) => ({
        status: r.status,
        type: r.headers.get('content-type') ?? '',
        body: await r.json().catch(() => null),
      }));
    const first = await call('get_financial_profile', {
      p_user_id: s.user,
      p_session_id: s.session,
    });
    const generation = first.body?.[0]?.generation;
    const row = () =>
      sql(
        `select generation || ' ' || revision || ' ' || md5(state::text) from public.financial_profiles where user_id = '${s.user}';`,
      );
    const before = row();
    const save = (extra = {}) =>
      call('save_financial_profile', {
        p_user_id: s.user,
        p_session_id: s.session,
        p_generation: generation,
        p_expected_revision: 1,
        p_state: EMPTY,
        ...extra,
      });
    const reproduced = [];
    const record = (code, r) => {
      const shape = `${r.status} ${r.body?.code} ${Object.keys(r.body ?? {})
        .sort()
        .join(',')} ${/^application\/json/.test(r.type)}`;
      check(
        `rollback evidence ${code}: a well-formed PostgREST error at HTTP ${evidence[code]}`,
        shape,
        `${evidence[code]} ${code} code,details,hint,message true`,
      );
      check(`rollback evidence ${code}: the profile row is unchanged`, row(), before);
      if (shape.startsWith(`${evidence[code]} ${code} `)) reproduced.push(code);
    };
    record('22023', await save({ p_generation: null }));
    record('22P02', await save({ p_generation: 'not-a-uuid' }));
    record('23514', await save({ p_state: { ...EMPTY, schemaVersion: 2 } }));
    {
      // 55P03: the profile row is held longer than the RPCs' 2 s lock_timeout.
      const held = new HeldSession();
      await held.run(
        `begin; select 1 from public.financial_profiles where user_id = '${s.user}' for update;`,
      );
      const r = await save();
      await held.run('rollback;');
      held.close();
      record('55P03', r);
    }
    {
      // 57014: two lock waits, each under the 2 s lock_timeout, together past the 2.5 s deadline.
      const holdUser = new HeldSession();
      const holdRow = new HeldSession();
      await holdUser.run(`begin; select 1 from auth.users where id = '${s.user}' for update;`);
      await holdRow.run(
        `begin; select 1 from public.financial_profiles where user_id = '${s.user}' for update;`,
      );
      const pending = save();
      await sleep(1500);
      await holdUser.run('rollback;');
      const r = await pending;
      await holdRow.run('rollback;');
      holdUser.close();
      holdRow.close();
      record('57014', r);
    }
    check(
      'rollback evidence: every allow-listed code was reproduced, and nothing else is listed',
      JSON.stringify(Object.keys(evidence).sort()),
      JSON.stringify(reproduced.sort()),
    );
  }
} finally {
  sql(`drop function if exists public.auth_it_slow(float8); notify pgrst, 'reload schema';`);
  // End any held transaction first: its row locks would otherwise make the account deletions wait.
  endHeldSessions();
  for (const u of users) await auth.deleteUser(u).catch(() => {});
  removeLeftoverUsers();
  const left = sql(`select count(*) from auth.users where email like 'auth-it-%@example.test';`);
  check('cleanup: no fictional users remain', left, '0');
}

if (failures) {
  console.log(`${failures} of ${count} auth integration checks failed`);
  process.exit(1);
}
console.log(`all ${count} auth integration checks passed`);
