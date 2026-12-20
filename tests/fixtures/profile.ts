import { execFileSync, spawn } from 'node:child_process';
import type { APIResponse, Page } from '@playwright/test';

/**
 * Profile API helpers for browser tests (S3.2b-2). Database access is `docker exec psql` against
 * the LOCAL stack only, used to hold locks, revoke sessions and read rows from a separate
 * connection, exactly as the database suites do. Fictional users only.
 */
const DB = process.env.SUPABASE_DB_CONTAINER ?? 'supabase_db_wealth-advisor';
const ORIGIN = 'http://127.0.0.1:3000';
const psqlArgs = [
  'exec',
  '-i',
  DB,
  'psql',
  '-U',
  'postgres',
  '-d',
  'postgres',
  '-qAt',
  '-v',
  'ON_ERROR_STOP=1',
];

export const sql = (text: string) =>
  execFileSync('docker', psqlArgs, { input: text, encoding: 'utf8', timeout: 30000 }).trim();

/** Holds a lock for `seconds` in its own transaction; resolves when it has been released. */
export async function holdLock(lockQuery: string, seconds: number): Promise<() => Promise<void>> {
  const child = spawn('docker', psqlArgs, { stdio: ['pipe', 'ignore', 'ignore'] });
  const done = new Promise<void>((resolve) => child.on('exit', () => resolve()));
  child.stdin.end(`begin; ${lockQuery}; select pg_sleep(${seconds}); rollback;\n`);
  // Wait (bounded) until the holder's lock is actually granted.
  for (let i = 0; i < 100; i++) {
    const held = sql(
      `select count(*) from pg_stat_activity where query like '%pg_sleep(${seconds})%' and state = 'active' and pid <> pg_backend_pid();`,
    );
    if (held !== '0') break;
    await new Promise((r) => setTimeout(r, 50));
  }
  return () => done;
}

/** generation, revision and a digest of the stored state, read from a separate connection. */
export const profileRow = (email: string) =>
  sql(
    `select coalesce((select p.generation || ' ' || p.revision || ' ' || md5(p.state::text)
       from public.financial_profiles p join auth.users u on u.id = p.user_id
      where u.email = '${email.replace(/'/g, "''")}'), 'none');`,
  );

/** octet_length of the jsonb text form the table constraint measures. */
export const jsonbSize = (doc: unknown) =>
  Number(sql(`select octet_length($json$${JSON.stringify(doc)}$json$::jsonb::text);`));

type Body = Record<string, unknown>;
const writeHeaders = { origin: ORIGIN, 'content-type': 'application/json' };

export interface ApiResult {
  status: number;
  body: Body;
  headers: Record<string, string>;
  ms: number;
}
async function result(started: number, res: APIResponse): Promise<ApiResult> {
  return {
    status: res.status(),
    body: (await res.json().catch(() => ({}))) as Body,
    headers: res.headers(),
    ms: Date.now() - started,
  };
}

/** The profile API, called with this page's cookies (the signed-in browser). */
export const profileApi = (page: Page) => ({
  get: async () => {
    const t = Date.now();
    return result(t, await page.request.get('/api/profile', { maxRedirects: 0 }));
  },
  put: async (body: unknown, headers: Record<string, string> = writeHeaders) => {
    const t = Date.now();
    return result(
      t,
      await page.request.put('/api/profile', { data: body, headers, maxRedirects: 0 }),
    );
  },
  delete: async (body: unknown, headers: Record<string, string> = writeHeaders) => {
    const t = Date.now();
    return result(
      t,
      await page.request.delete('/api/profile', { data: body, headers, maxRedirects: 0 }),
    );
  },
});

/** Saves `state` as the signed-in account's plan through the real API (S3.3 test seeding). */
export async function seedProfile(page: Page, state: unknown) {
  const read = await profileApi(page).get();
  if (read.status !== 200) throw new Error(`profile read failed: ${read.status}`);
  const { generation, revision } = read.body as { generation: string; revision: number };
  const saved = await profileApi(page).put({ generation, revision, state });
  if (saved.status !== 200) throw new Error(`profile save failed: ${saved.status}`);
}
