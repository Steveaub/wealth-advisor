import { expect, test, type Page } from '@playwright/test';
import { emptyAppState } from '../src/lib/state/contracts';
import {
  demoJourneyDocuments,
  documentOfSize,
  heavyRealisticDocument,
  schemaMaximumDocument,
} from '../src/lib/state/fixtures/representative-documents';
import { documentBytes, sameDocument } from '../src/lib/state/profile-document';
import { emergencyAccepted, retirementAccepted } from '../src/test/eval/starts';
import {
  createConfirmedUser,
  sessionCookies,
  signInThroughUi,
  storedRefreshToken,
  storedSessionId,
} from './fixtures/auth';
import { holdLock, jsonbSize, profileApi, profileRow, sql } from './fixtures/profile';

/**
 * S3.2b-2: the financial profile API against the real route, the real local Auth server and the
 * real database (S3.2b spec §8, layer "I"). Fictional users and fictional documents only.
 */
test.use({ storageState: { cookies: [], origins: [] } });
test.describe.configure({ mode: 'serial' });
// Removes the fictional users this worker created (and, by cascade, their profiles), so the local
// database is left as the database suites expect. Only this worker's own users: the other project
// may be running this file at the same time.
const created: string[] = [];
test.afterAll(() => {
  const list = created.map((e) => `'${e.replace(/'/g, "''")}'`).join(',');
  if (list) sql(`delete from auth.users where email in (${list});`);
});

async function signedIn(page: Page, label: string) {
  const user = await createConfirmedUser(label);
  created.push(user.email);
  await signInThroughUi(page, user.email, user.password);
  return { ...user, api: profileApi(page) };
}
type Loaded = { generation: string; revision: number; state: unknown };
const NO_STORE = (headers: Record<string, string>) => {
  expect(headers['cache-control']).toBe('no-store');
  expect(headers['x-content-type-options']).toBe('nosniff');
};

test('T-A1: without a session every method is refused before the handler, writes not committed', async ({
  page,
}) => {
  const api = profileApi(page);
  const get = await api.get();
  expect(get.status).toBe(401);
  expect(get.body).toEqual({ error: 'Sign in required.', code: 'sign_in_required' });
  for (const write of [
    await api.put({ generation: crypto.randomUUID(), revision: 1, state: emptyAppState() }),
    await api.delete({ generation: crypto.randomUUID() }),
  ]) {
    expect(write.status).toBe(401);
    expect(write.body).toEqual({
      error: 'Sign in required.',
      code: 'sign_in_required',
      outcome: 'not_committed',
    });
    NO_STORE(write.headers);
  }
});

test('T-P1–T-P3, T-C2–T-C4, T-E1: read, save, re-send, reset and stale writes', async ({
  page,
}) => {
  const { email, api } = await signedIn(page, 'profile-lifecycle');

  // T-P1: the first read creates the empty profile.
  const first = await api.get();
  expect(first.status).toBe(200);
  NO_STORE(first.headers);
  const loaded = first.body as Loaded;
  expect(loaded.revision).toBe(1);
  expect(loaded.state).toEqual(emptyAppState());

  // T-P2 + T-E1: save at the current base; jsonb reorders keys, equality is semantic.
  const doc = retirementAccepted();
  const saved = await api.put({ generation: loaded.generation, revision: 1, state: doc });
  expect(saved.status).toBe(200);
  expect(saved.body).toEqual({ outcome: 'committed', generation: loaded.generation, revision: 2 });
  const reread = (await api.get()).body as Loaded;
  expect(reread.revision).toBe(2);
  expect(sameDocument(reread.state, doc)).toBe(true);
  const changed = structuredClone(doc);
  (changed.ledger.find((f) => typeof f.value === 'number')!.value as number) += 1;
  expect(sameDocument(reread.state, changed)).toBe(false);

  // T-C4: re-sending the identical committed request is a conflict; still one commit.
  const again = await api.put({ generation: loaded.generation, revision: 1, state: doc });
  expect(again.status).toBe(409);
  expect(again.body).toMatchObject({ code: 'conflict', outcome: 'not_committed' });
  expect(profileRow(email).split(' ')[1]).toBe('2');

  // T-P3: reset at the current generation.
  const reset = await api.delete({ generation: loaded.generation });
  expect(reset.status).toBe(200);
  expect(reset.body.outcome).toBe('committed');
  expect(reset.body.generation).not.toBe(loaded.generation);
  expect(reset.body.revision as number).toBeGreaterThan(2);
  const afterReset = (await api.get()).body as Loaded;
  expect(afterReset.generation).toBe(reset.body.generation);
  expect(afterReset.state).toEqual(emptyAppState());

  // T-C2: a save based on the pre-reset generation never resurrects data.
  const stale = await api.put({ generation: loaded.generation, revision: 2, state: doc });
  expect(stale.status).toBe(409);
  // T-C3: a reset of a stale generation resets nothing.
  const row = profileRow(email);
  const staleReset = await api.delete({ generation: loaded.generation });
  expect(staleReset.status).toBe(409);
  expect(profileRow(email)).toBe(row);
  expect(((await api.get()).body as Loaded).state).toEqual(emptyAppState());
});

test('T-C1: two saves at the same base, exactly one commits and the saved state is the winner', async ({
  page,
}) => {
  const { api } = await signedIn(page, 'profile-race');
  const { generation } = (await api.get()).body as Loaded;
  const a = emergencyAccepted();
  const b = retirementAccepted();
  const [ra, rb] = await Promise.all([
    api.put({ generation, revision: 1, state: a }),
    api.put({ generation, revision: 1, state: b }),
  ]);
  expect([ra.status, rb.status].sort()).toEqual([200, 409]);
  const winner = ra.status === 200 ? a : b;
  const saved = (await api.get()).body as Loaded;
  expect(saved.revision).toBe(2);
  expect(sameDocument(saved.state, winner)).toBe(true);
});

test('T-A7, T-A5: two accounts see only their own profile; identity never comes from the body', async ({
  browser,
}) => {
  const pa = await (await browser.newContext()).newPage();
  const pb = await (await browser.newContext()).newPage();
  const a = await signedIn(pa, 'profile-iso-a');
  const b = await signedIn(pb, 'profile-iso-b');
  const ga = (await a.api.get()).body as Loaded;
  const gb = (await b.api.get()).body as Loaded;
  expect(ga.generation).not.toBe(gb.generation);
  expect(
    (await a.api.put({ generation: ga.generation, revision: 1, state: emergencyAccepted() }))
      .status,
  ).toBe(200);
  // B presents A's generation: it is not B's profile, so it is a conflict and A is untouched.
  const rowA = profileRow(a.email);
  const cross = await b.api.put({
    generation: ga.generation,
    revision: 2,
    state: retirementAccepted(),
  });
  expect(cross.status).toBe(409);
  expect(profileRow(a.email)).toBe(rowA);
  const crossReset = await b.api.delete({ generation: ga.generation });
  expect(crossReset.status).toBe(409);
  expect(profileRow(a.email)).toBe(rowA);
  // A body naming another user is refused outright (strict envelope).
  const smuggled = await b.api.put({
    generation: gb.generation,
    revision: 1,
    state: emptyAppState(),
    user_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  });
  expect(smuggled.status).toBe(400);
  expect(((await b.api.get()).body as Loaded).revision).toBe(1);
  expect(sameDocument(((await a.api.get()).body as Loaded).state, emergencyAccepted())).toBe(true);
});

test('T-S1: a session revoked between requests gets 401 session_inactive and its cookies cleared', async ({
  page,
  context,
}) => {
  const { api } = await signedIn(page, 'profile-revoked');
  const { generation } = (await api.get()).body as Loaded;
  sql(`delete from auth.sessions where id = '${await storedSessionId(context)}';`);
  // The access token is still valid locally (ES256), so the proxy lets it through; the RPC's own
  // session check refuses it.
  const write = await api.put({ generation, revision: 1, state: emergencyAccepted() });
  expect(write.status).toBe(401);
  expect(write.body).toMatchObject({ code: 'session_inactive', outcome: 'not_committed' });
  expect(await sessionCookies(context)).toEqual([]);
});

test('T-D2: a read blocked past the lock deadline answers 503 promptly, with no data', async ({
  page,
}) => {
  const { email, api } = await signedIn(page, 'profile-read-held');
  await api.get();
  const release = await holdLock(`select 1 from auth.users where email = '${email}' for update`, 3);
  const read = await api.get();
  await release();
  expect(read.status).toBe(503);
  expect(read.body).toEqual({
    error: 'Your profile can’t be loaded right now. Try again in a moment.',
    code: 'profile_unavailable',
  });
  expect(read.headers['retry-after']).toBe('2');
  expect(read.ms).toBeLessThanOrEqual(4_000);
});

test('T-D3, T-R1, T-R2: a save blocked on the profile row rolls back, refreshes still succeed, nothing changes', async ({
  page,
  context,
}) => {
  const { email, api } = await signedIn(page, 'profile-write-held');
  const { generation } = (await api.get()).body as Loaded;
  const before = profileRow(email);
  const release = await holdLock(
    `select 1 from public.financial_profiles p join auth.users u on u.id = p.user_id where u.email = '${email}' for update`,
    3,
  );
  // The same session refreshes while its save waits (requirement 4): Auth answers quickly.
  const refreshToken = await storedRefreshToken(context);
  const [write, refresh] = await Promise.all([
    api.put({ generation, revision: 1, state: emergencyAccepted() }),
    (async () => {
      await new Promise((r) => setTimeout(r, 300));
      const started = Date.now();
      const res = await page.request.post(
        `${process.env.SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`,
        {
          headers: { apikey: process.env.SUPABASE_PUBLISHABLE_KEY ?? '' },
          data: { refresh_token: refreshToken },
        },
      );
      return { status: res.status(), ms: Date.now() - started };
    })(),
  ]);
  await release();
  expect(write.status).toBe(503);
  expect(write.body).toEqual({
    error: 'The save didn’t go through, and nothing was changed. Try again in a moment.',
    code: 'write_rolled_back',
    outcome: 'not_committed',
  });
  expect(refresh.status).toBe(200); // never 409
  expect(refresh.ms).toBeLessThan(5_000);
  expect(profileRow(email)).toBe(before);
  // Still signed in: the browser's session works and the profile is unchanged.
  const after = await api.get();
  expect(after.status).toBe(200);
  expect((after.body as Loaded).revision).toBe(1);
});

test('T-V10: a stored document this version cannot open is refused, and the row is left untouched', async ({
  page,
}) => {
  const { email, api } = await signedIn(page, 'profile-unreadable');
  await api.get();
  sql(`update public.financial_profiles p set state = p.state || '{"futureField": true}'::jsonb
         from auth.users u where u.id = p.user_id and u.email = '${email}';`);
  const row = profileRow(email);
  const read = await api.get();
  expect(read.status).toBe(503);
  expect(read.body).toEqual({
    error: 'Your saved profile can’t be opened by this version of the app.',
    code: 'profile_unreadable',
  });
  expect(read.body).not.toHaveProperty('state');
  expect(profileRow(email)).toBe(row);
});

test('T-V6, T-V9 (revised D3): sizes, boundaries and real round trips through the stack', async ({
  page,
}) => {
  test.slow();
  const { email, api } = await signedIn(page, 'profile-size');
  const { generation } = (await api.get()).body as Loaded;
  let { revision } = (await api.get()).body as Loaded;
  const KiB = 1024;
  const documents = {
    ...demoJourneyDocuments(),
    heavyRealistic: heavyRealisticDocument(),
    schemaMaximum: schemaMaximumDocument(),
    atLimit: documentOfSize(512 * KiB),
  };
  const sizes: Record<string, { compact: number; jsonb: number }> = {};
  for (const [name, doc] of Object.entries(documents))
    sizes[name] = { compact: documentBytes(doc), jsonb: jsonbSize(doc) };
  test.info().annotations.push({ type: 'T-V9 sizes (bytes)', description: JSON.stringify(sizes) });
  console.log('T-V9 sizes (bytes):', JSON.stringify(sizes));

  // 2x headroom for the demo journeys and the heavy realistic profile, in both measures.
  for (const name of [...Object.keys(demoJourneyDocuments()), 'heavyRealistic']) {
    expect(sizes[name].compact, name).toBeLessThanOrEqual((512 * KiB) / 2);
    expect(sizes[name].jsonb, name).toBeLessThanOrEqual((1024 * KiB) / 2);
  }
  // Any accepted document's jsonb text is under the database's 1 MiB constraint.
  for (const [name, { jsonb }] of Object.entries(sizes))
    expect(jsonb, name).toBeLessThan(1024 * KiB);

  // Real round trips: each is saved, read back as the same document, within the budgets
  // (2.5 s server deadline, 4 s client timeout; the whole request well under maxDuration).
  const timings: Record<string, { put: number; get: number }> = {};
  for (const name of ['heavyRealistic', 'schemaMaximum', 'atLimit'] as const) {
    const saved = await api.put({ generation, revision, state: documents[name] });
    expect(saved.status, name).toBe(200);
    expect(saved.body).toEqual({ outcome: 'committed', generation, revision: revision + 1 });
    revision += 1;
    const read = await api.get();
    expect(read.status, name).toBe(200);
    expect((read.body as Loaded).revision).toBe(revision);
    expect(sameDocument((read.body as Loaded).state, documents[name]), name).toBe(true);
    timings[name] = { put: saved.ms, get: read.ms };
    expect(saved.ms, name).toBeLessThan(4_000);
    expect(read.ms, name).toBeLessThan(4_000);
  }
  test.info().annotations.push({ type: 'round trips (ms)', description: JSON.stringify(timings) });
  console.log('round trips (ms):', JSON.stringify(timings));

  // Boundaries: one byte over the parsed-document limit, and bodies over their caps, are refused
  // before the database; nothing changes.
  const row = profileRow(email);
  const over = await api.put({ generation, revision, state: documentOfSize(512 * KiB + 1) });
  expect(over.status).toBe(413);
  expect(over.body).toMatchObject({ code: 'too_large', outcome: 'not_committed' });
  const bigBody = await api.put({ generation, revision, state: { pad: 'x'.repeat(577 * KiB) } });
  expect(bigBody.status).toBe(413);
  const del = await api.delete({ generation, padding: 'x'.repeat(2048) });
  expect(del.status).toBe(413);
  expect(profileRow(email)).toBe(row);
});
