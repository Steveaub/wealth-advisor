import { beforeEach, describe, expect, it } from 'vitest';
import { emptyAppState, type AppState } from './contracts';
import {
  DEFAULT_RECHECK_MS,
  ProfileSync,
  SYNC_TEXT,
  type SaveStatus,
  type SyncView,
} from './profile-sync';

/**
 * S3.3 client persistence: every §5 reconciliation row, conflict choices, resets, and the rule
 * that no write is ever sent again without the person's explicit choice.
 */

const G1 = '11111111-1111-4111-8111-111111111111';
const G2 = '22222222-2222-4222-8222-222222222222';

const doc = (text: string): AppState => ({
  ...emptyAppState(),
  turns: [{ role: 'user', text }],
});

type Answer = { status: number; body?: unknown } | 'network';
interface Call {
  method: string;
  body: unknown;
}

function harness() {
  const answers: Answer[] = [];
  const calls: Call[] = [];
  const timers: { fn: () => void; ms: number; id: number }[] = [];
  let nextId = 1;
  const adopted: { state: AppState; notice?: string }[] = [];
  const notices: string[] = [];
  let view: SyncView = { phase: 'loading' };
  const fetch = (async (_url: string, init: RequestInit) => {
    calls.push({
      method: String(init.method),
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    });
    const a = answers.shift();
    if (!a) throw new Error(`no answer queued for ${init.method}`);
    if (a === 'network') throw new TypeError('Failed to fetch');
    return new Response(a.body === undefined ? 'not json' : JSON.stringify(a.body), {
      status: a.status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof globalThis.fetch;
  const sync = new ProfileSync(
    {
      fetch,
      setTimeout: (fn, ms) => {
        const id = nextId++;
        timers.push({ fn, ms, id });
        return id;
      },
      clearTimeout: (id) => {
        const i = timers.findIndex((t) => t.id === id);
        if (i >= 0) timers.splice(i, 1);
      },
    },
    {
      adopt: (state, notice) => adopted.push({ state, notice }),
      notice: (t) => notices.push(t),
      changed: (v) => (view = v),
    },
  );
  /** Runs every due timer (debounce, recheck), awaiting the work it starts. */
  async function tick() {
    const due = timers.splice(0);
    for (const t of due) t.fn();
    await settle();
  }
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const status = (): SaveStatus => {
    if (view.phase !== 'ready') throw new Error(`not ready: ${view.phase}`);
    return view.status;
  };
  const writes = () => calls.filter((c) => c.method !== 'GET');
  return {
    sync,
    answers,
    calls,
    timers,
    adopted,
    notices,
    tick,
    settle,
    status,
    writes,
    view: () => view,
  };
}

const read = (generation: string, revision: number, state: AppState) => ({
  status: 200,
  body: { generation, revision, state },
});
const committed = (generation: string, revision: number) => ({
  status: 200,
  body: { outcome: 'committed', generation, revision },
});
const conflict = {
  status: 409,
  body: { error: 'x', code: 'conflict', outcome: 'not_committed' },
};
const unknownAnswer = (revision?: number) => ({
  status: 503,
  body: {
    error: 'x',
    code: 'outcome_unknown',
    outcome: 'unknown',
    basedOn: { generation: G1, revision },
    recheckAfterMs: 15000,
  },
});

/** Loaded at G1 revision 1 holding `doc('a')`. */
async function loaded() {
  const h = harness();
  h.answers.push(read(G1, 1, doc('a')));
  await h.sync.load();
  return h;
}

describe('loading', () => {
  it('adopts the saved plan and reports it saved', async () => {
    const h = await loaded();
    expect(h.adopted).toEqual([{ state: doc('a'), notice: undefined }]);
    expect(h.status()).toEqual({ kind: 'saved' });
  });

  it.each([
    [
      { status: 503, body: { code: 'profile_unavailable', error: 'x' } },
      SYNC_TEXT.loadUnavailable,
      true,
    ],
    ['network' as const, SYNC_TEXT.loadUnavailable, true],
    [
      { status: 503, body: { code: 'profile_unreadable', error: 'x' } },
      SYNC_TEXT.loadUnreadable,
      false,
    ],
    [
      { status: 503, body: { code: 'auth_unavailable', error: 'x' } },
      SYNC_TEXT.authUnavailable,
      true,
    ],
    [
      { status: 200, body: { generation: 'nope', revision: 1, state: {} } },
      SYNC_TEXT.loadUnavailable,
      true,
    ],
  ])('a failed load shows no plan and changes nothing (%#)', async (answer, message, retryable) => {
    const h = harness();
    h.answers.push(answer);
    await h.sync.load();
    expect(h.view()).toEqual({ phase: 'load_failed', message, retryable });
    expect(h.adopted).toEqual([]);
  });

  it('a stored plan that fails the schema is unreadable, never partly used', async () => {
    const h = harness();
    h.answers.push({
      status: 200,
      body: { generation: G1, revision: 1, state: { schemaVersion: 1 } },
    });
    await h.sync.load();
    expect(h.view()).toMatchObject({ phase: 'load_failed', message: SYNC_TEXT.loadUnreadable });
  });

  it('401 is signed out; an unconfigured server keeps the plan on the page only', async () => {
    const a = harness();
    a.answers.push({ status: 401, body: { code: 'sign_in_required', error: 'x' } });
    await a.sync.load();
    expect(a.view()).toEqual({ phase: 'signed_out' });
    const b = harness();
    b.answers.push({ status: 503, body: { code: 'profile_unconfigured', error: 'x' } });
    await b.sync.load();
    expect(b.view()).toEqual({ phase: 'local_only' });
  });

  it('nothing is saved before the load, and edits during loading are not sent', async () => {
    const h = harness();
    h.sync.edited(doc('typed early'));
    expect(h.timers).toEqual([]);
    expect(h.calls).toEqual([]);
  });
});

describe('saving', () => {
  it('debounces edits into one compare-and-set save at the loaded base', async () => {
    const h = await loaded();
    h.sync.edited(doc('b'));
    h.sync.edited(doc('c'));
    expect(h.status()).toEqual({ kind: 'unsaved' });
    h.answers.push(committed(G1, 2));
    await h.tick();
    expect(h.writes()).toEqual([
      { method: 'PUT', body: { generation: G1, revision: 1, state: doc('c') } },
    ]);
    expect(h.status()).toEqual({ kind: 'saved' });
  });

  it('an edit back to the saved plan sends nothing', async () => {
    const h = await loaded();
    h.sync.edited(doc('b'));
    h.sync.edited(doc('a'));
    expect(h.status()).toEqual({ kind: 'saved' });
    await h.tick();
    expect(h.writes()).toEqual([]);
  });

  it('edits made during a save are a new save based on the committed revision', async () => {
    const h = await loaded();
    h.sync.edited(doc('b'));
    h.answers.push(committed(G1, 2), committed(G1, 3));
    const flushing = h.sync.flush();
    h.sync.edited(doc('c')); // arrives while the PUT is in flight
    await flushing;
    await h.tick();
    expect(h.writes().map((w) => w.body)).toEqual([
      { generation: G1, revision: 1, state: doc('b') },
      { generation: G1, revision: 2, state: doc('c') },
    ]);
    expect(h.status()).toEqual({ kind: 'saved' });
  });

  it('sends only the last 12 turns, redacted, and compares in that stored form', async () => {
    const h = await loaded();
    const long: AppState = {
      ...emptyAppState(),
      turns: Array.from({ length: 15 }, (_, i) => ({ role: 'user' as const, text: `t${i}` })),
    };
    h.sync.edited(long);
    h.answers.push(committed(G1, 2));
    await h.tick();
    const sent = h.writes()[0].body as { state: AppState };
    expect(sent.state.turns).toHaveLength(12);
    h.sync.edited(long); // unchanged in stored form: nothing more to send
    expect(h.status()).toEqual({ kind: 'saved' });
  });

  it.each([
    [
      {
        status: 503,
        body: {
          error: 'The save didn’t go through, and nothing was changed. Try again in a moment.',
          code: 'write_rolled_back',
          outcome: 'not_committed',
        },
      },
      'The save didn’t go through, and nothing was changed. Try again in a moment.',
    ],
    [
      {
        status: 422,
        body: {
          error: 'Something here looks like an account number or credential, so it wasn’t saved.',
          code: 'sensitive_content',
          outcome: 'not_committed',
        },
      },
      'Something here looks like an account number or credential, so it wasn’t saved.',
    ],
    [
      { status: 503, body: { error: 'anything', code: 'surprise', outcome: 'not_committed' } },
      SYNC_TEXT.failedGeneric,
    ],
  ])(
    'a confirmed refusal pauses autosave until the person tries again (%#)',
    async (answer, message) => {
      const h = await loaded();
      h.sync.edited(doc('b'));
      h.answers.push(answer);
      await h.tick();
      expect(h.status()).toEqual({ kind: 'failed', message });
      h.sync.edited(doc('c'));
      await h.tick();
      expect(h.writes()).toHaveLength(1); // no automatic write
      h.answers.push(committed(G1, 2));
      await h.sync.saveAgain();
      expect(h.writes()[1].body).toEqual({ generation: G1, revision: 1, state: doc('c') });
      expect(h.status()).toEqual({ kind: 'saved' });
    },
  );

  it('401 stops saving and keeps the changes on the page', async () => {
    const h = await loaded();
    h.sync.edited(doc('b'));
    h.answers.push({
      status: 401,
      body: { error: 'x', code: 'session_inactive', outcome: 'not_committed' },
    });
    await h.tick();
    expect(h.status()).toEqual({ kind: 'signed_out' });
    expect(h.sync.hasUnsavedWork()).toBe(true);
    h.sync.edited(doc('c'));
    await h.tick();
    expect(h.writes()).toHaveLength(1);
  });

  it('a 200 whose revision is not base + 1 is not trusted as this save', async () => {
    const h = await loaded();
    h.sync.edited(doc('b'));
    h.answers.push(committed(G1, 5));
    await h.tick();
    expect(h.status()).toMatchObject({ kind: 'unknown', check: 'waiting' });
  });
});

describe('unknown save outcomes (§5)', () => {
  async function unknownSave(answer: Answer = unknownAnswer(1)) {
    const h = await loaded();
    h.sync.edited(doc('b'));
    h.answers.push(answer);
    await h.tick();
    return h;
  }

  it.each([
    ['an outcome_unknown answer', unknownAnswer(1)],
    ['a lost response', 'network' as const],
    ['a gateway page that is not JSON', { status: 504 }],
    ['an error without outcome', { status: 502, body: { code: 'bad_gateway', error: 'x' } }],
  ])('%s is unknown, never success or failure, and is never resent', async (_, answer) => {
    const h = await unknownSave(answer as Answer);
    expect(h.status()).toEqual({
      kind: 'unknown',
      basedOn: { generation: G1, revision: 1 },
      intended: doc('b'),
      check: 'waiting',
    });
    expect(h.timers.map((t) => t.ms)).toEqual([DEFAULT_RECHECK_MS]);
    h.sync.edited(doc('c')); // further edits stay on the page
    expect(h.writes()).toHaveLength(1);
    expect(h.sync.hasUnsavedWork()).toBe(true);
  });

  it('the re-read shows the intended plan: saved-state statement, autosave resumes', async () => {
    const h = await unknownSave();
    h.answers.push(read(G1, 2, doc('b')));
    await h.tick(); // the scheduled re-read
    expect(h.calls.at(-1)?.method).toBe('GET');
    expect(h.status()).toEqual({ kind: 'saved', note: SYNC_TEXT.inSavedProfile });
    expect(h.writes()).toHaveLength(1);
  });

  it('another session saved identical content: still only a saved-state statement', async () => {
    // The same evidence as above; attribution is never claimed (no "your save succeeded" state).
    const h = await unknownSave();
    h.answers.push(read(G1, 3, doc('b')));
    await h.tick();
    expect(h.status()).toEqual({ kind: 'saved', note: SYNC_TEXT.inSavedProfile });
  });

  it('unchanged revision: undetermined; "Save again" re-sends at the same base only on request', async () => {
    const h = await unknownSave();
    h.answers.push(read(G1, 1, doc('a')));
    await h.tick();
    expect(h.status()).toMatchObject({ kind: 'unknown', check: 'undetermined' });
    await h.tick(); // no timer resends anything
    expect(h.writes()).toHaveLength(1);
    h.sync.edited(doc('c'));
    h.answers.push(conflict, read(G1, 2, doc('b'))); // the original committed late
    await h.sync.saveAgain();
    expect(h.writes()[1].body).toEqual({ generation: G1, revision: 1, state: doc('c') });
    expect(h.status()).toMatchObject({
      kind: 'conflict',
      cause: 'changed',
      remote: { revision: 2 },
    });
  });

  it('a newer revision with other content: conflict, nothing overwritten', async () => {
    const h = await unknownSave();
    h.answers.push(read(G1, 2, doc('other device')));
    await h.tick();
    expect(h.status()).toEqual({
      kind: 'conflict',
      cause: 'changed',
      remote: { generation: G1, revision: 2, state: doc('other device') },
    });
    expect(h.adopted).toHaveLength(1); // only the initial load
  });

  it('a new generation: reset elsewhere, edits kept and reapplied only by choice', async () => {
    const h = await unknownSave();
    h.answers.push(read(G2, 2, emptyAppState()));
    await h.tick();
    expect(h.status()).toMatchObject({
      kind: 'conflict',
      cause: 'reset',
      remote: { generation: G2 },
    });
    expect(h.writes()).toHaveLength(1);
    h.sync.review(); // the reset plan is shown first
    h.answers.push(committed(G2, 3));
    await h.sync.saveAgain(); // "Use my version instead"
    expect(h.writes()[1].body).toEqual({ generation: G2, revision: 2, state: doc('b') });
    expect(h.status()).toEqual({ kind: 'saved' });
  });

  it('a failed re-read keeps everything and sends nothing; checking again is a read', async () => {
    const h = await unknownSave();
    h.answers.push({ status: 503, body: { code: 'profile_unavailable', error: 'x' } });
    await h.tick();
    expect(h.status()).toMatchObject({ kind: 'unknown', check: 'failed' });
    h.answers.push(read(G1, 2, doc('b')));
    await h.sync.check();
    expect(h.status()).toEqual({ kind: 'saved', note: SYNC_TEXT.inSavedProfile });
    expect(h.writes()).toHaveLength(1);
  });

  it('a re-read refused with 401 ends saving without clearing the page', async () => {
    const h = await unknownSave();
    h.answers.push({ status: 401, body: { code: 'session_inactive', error: 'x' } });
    await h.tick();
    expect(h.status()).toEqual({ kind: 'signed_out' });
  });
});

describe('conflicts', () => {
  async function conflicted() {
    const h = await loaded();
    h.sync.edited(doc('mine'));
    h.answers.push(conflict, read(G1, 2, doc('theirs')));
    await h.tick();
    return h;
  }

  it('409 loads the saved version and asks; "Keep the saved version" adopts it', async () => {
    const h = await conflicted();
    expect(h.status()).toMatchObject({
      kind: 'conflict',
      cause: 'changed',
      remote: { revision: 2 },
    });
    h.sync.keepSaved();
    expect(h.adopted.at(-1)).toEqual({ state: doc('theirs'), notice: undefined });
    expect(h.status()).toEqual({ kind: 'saved' });
    expect(h.writes()).toHaveLength(1);
  });

  it('PR #89 P1: nothing can replace the saved version before the person has seen it', async () => {
    const h = await conflicted();
    await h.sync.saveAgain(); // refused: the saved version was never shown
    expect(h.writes()).toHaveLength(1);
    h.sync.review();
    // The page now shows the saved version; the person's own plan is held separately.
    expect(h.adopted.at(-1)).toEqual({ state: doc('theirs'), notice: undefined });
    expect(h.status()).toMatchObject({ kind: 'conflict', mine: doc('mine') });
    expect(h.sync.hasUnsavedWork()).toBe(true);
    await h.tick();
    expect(h.writes()).toHaveLength(1); // reviewing sends nothing
  });

  it('a newer save before "Use my version instead" is confirmed asks for a new review', async () => {
    const h = await conflicted();
    h.sync.review();
    // Another tab saves revision 3 while this one shows revision 2.
    h.answers.push(conflict, read(G1, 3, doc('theirs, again')));
    await h.sync.saveAgain();
    expect(h.writes()[1].body).toMatchObject({ generation: G1, revision: 2 });
    const s = h.status();
    expect(s).toMatchObject({ kind: 'conflict', cause: 'changed', remote: { revision: 3 } });
    expect(s).not.toHaveProperty('mine'); // nothing can replace revision 3 unseen
    await h.sync.saveAgain();
    expect(h.writes()).toHaveLength(2);
    h.sync.review();
    expect(h.adopted.at(-1)).toEqual({ state: doc('theirs, again'), notice: undefined });
    h.answers.push(committed(G1, 4));
    await h.sync.saveAgain();
    expect(h.writes()[2].body).toEqual({ generation: G1, revision: 3, state: doc('mine') });
    expect(h.writes()).toHaveLength(3); // no automatic retry anywhere
  });

  it('a reset elsewhere before "Use my version instead" is confirmed asks for a new review', async () => {
    const h = await conflicted();
    h.sync.review();
    h.answers.push(conflict, read(G2, 1, emptyAppState()));
    await h.sync.saveAgain();
    const s = h.status();
    expect(s).toMatchObject({ kind: 'conflict', cause: 'reset', remote: { generation: G2 } });
    expect(s).not.toHaveProperty('mine');
    expect(h.writes()).toHaveLength(2);
  });

  it('"Use my version instead", after review, saves the held plan on top of the version shown', async () => {
    const h = await conflicted();
    h.sync.review();
    h.answers.push(committed(G1, 3));
    await h.sync.saveAgain();
    expect(h.writes()[1].body).toEqual({ generation: G1, revision: 2, state: doc('mine') });
    expect(h.adopted.at(-1)).toEqual({ state: doc('mine'), notice: undefined });
    expect(h.status()).toEqual({ kind: 'saved' });
  });

  it('"Keep this saved version", after review, drops the held plan and saves later edits normally', async () => {
    const h = await conflicted();
    h.sync.review();
    h.sync.edited(doc('theirs, edited while reviewing'));
    expect(h.writes()).toHaveLength(1); // nothing autosaved while undecided
    h.sync.keepSaved();
    expect(h.status()).toEqual({ kind: 'unsaved' });
    h.answers.push(committed(G1, 3));
    await h.tick();
    expect(h.writes()[1].body).toEqual({
      generation: G1,
      revision: 2,
      state: doc('theirs, edited while reviewing'),
    });
  });

  it('409 after another device reset: the conflict says it was reset', async () => {
    const h = await loaded();
    h.sync.edited(doc('mine'));
    h.answers.push(conflict, read(G2, 2, emptyAppState()));
    await h.tick();
    expect(h.status()).toMatchObject({
      kind: 'conflict',
      cause: 'reset',
      remote: { generation: G2 },
    });
  });

  it('a conflict whose latest version can’t be loaded offers only a re-read', async () => {
    const h = await loaded();
    h.sync.edited(doc('mine'));
    h.answers.push(conflict, 'network');
    await h.tick();
    expect(h.status()).toEqual({ kind: 'conflict', cause: 'changed', remote: null });
    await h.sync.saveAgain(); // nothing to base it on: refused locally
    expect(h.writes()).toHaveLength(1);
    h.answers.push(read(G1, 2, doc('theirs')));
    await h.sync.check();
    expect(h.status()).toMatchObject({ kind: 'conflict', remote: { revision: 2 } });
  });
});

describe('other tabs and devices', () => {
  it('PR #89 P1: an edit made during a focus re-read is saved, never left as "saved"', async () => {
    const h = await loaded();
    h.answers.push(read(G1, 1, doc('a')));
    const refreshing = h.sync.refresh();
    h.sync.edited(doc('typed during the read'));
    // Shown at once, while the read is still in flight; nothing is sent until it answers.
    expect(h.status()).toEqual({ kind: 'unsaved' });
    expect(h.sync.hasUnsavedWork()).toBe(true);
    await h.tick();
    expect(h.writes()).toHaveLength(0);
    await refreshing;
    expect(h.status()).toEqual({ kind: 'unsaved' });
    h.answers.push(committed(G1, 2));
    await h.tick();
    expect(h.writes()[0].body).toEqual({
      generation: G1,
      revision: 1,
      state: doc('typed during the read'),
    });
    expect(h.status()).toEqual({ kind: 'saved' });
  });

  it('PR #89 P1: an edit during a focus re-read that finds a newer save is never replaced', async () => {
    const h = await loaded();
    h.answers.push(read(G1, 2, doc('from phone')));
    const refreshing = h.sync.refresh();
    h.sync.edited(doc('typed during the read'));
    await refreshing;
    expect(h.adopted).toHaveLength(1); // the page's edit is not overwritten
    // Saved against the base the page holds, so the newer save surfaces as a conflict.
    h.answers.push(conflict, read(G1, 2, doc('from phone')));
    await h.tick();
    expect(h.writes()[0].body).toMatchObject({ generation: G1, revision: 1 });
    expect(h.status()).toMatchObject({
      kind: 'conflict',
      cause: 'changed',
      remote: { revision: 2 },
    });
  });

  it('a failed focus re-read still saves edits made during it', async () => {
    const h = await loaded();
    h.answers.push('network');
    const refreshing = h.sync.refresh();
    h.sync.edited(doc('typed during the read'));
    await refreshing;
    expect(h.status()).toEqual({ kind: 'unsaved' });
  });

  it('on focus with nothing unsaved, a newer save is shown with a notice', async () => {
    const h = await loaded();
    h.answers.push(read(G1, 4, doc('from phone')));
    await h.sync.refresh();
    expect(h.adopted.at(-1)).toEqual({
      state: doc('from phone'),
      notice: SYNC_TEXT.updatedElsewhere,
    });
  });

  it('on focus with unsaved changes, nothing is read or replaced', async () => {
    const h = await loaded();
    h.sync.edited(doc('mine'));
    await h.sync.refresh();
    expect(h.calls).toHaveLength(1);
  });

  it('the same version, or a failed read, changes nothing', async () => {
    const h = await loaded();
    h.answers.push(read(G1, 1, doc('a')), 'network');
    await h.sync.refresh();
    await h.sync.refresh();
    expect(h.adopted).toHaveLength(1);
    expect(h.status()).toEqual({ kind: 'saved' });
  });
});

describe('start fresh (reset)', () => {
  it('resets the generation shown and adopts the empty plan', async () => {
    const h = await loaded();
    h.answers.push(committed(G2, 2));
    await h.sync.reset();
    expect(h.writes()).toEqual([{ method: 'DELETE', body: { generation: G1 } }]);
    expect(h.adopted.at(-1)).toEqual({ state: emptyAppState(), notice: SYNC_TEXT.resetDone });
    h.sync.edited(emptyAppState());
    expect(h.status()).toEqual({ kind: 'saved' });
    h.sync.edited(doc('new start'));
    h.answers.push(committed(G2, 3));
    await h.tick();
    expect(h.writes()[1].body).toEqual({ generation: G2, revision: 2, state: doc('new start') });
  });

  it('403 asks for a recent sign-in and changes nothing', async () => {
    const h = await loaded();
    h.answers.push({
      status: 403,
      body: { error: 'x', code: 'reauthenticate', outcome: 'not_committed' },
    });
    await h.sync.reset();
    expect(h.status()).toEqual({ kind: 'reauthenticate' });
    expect(h.adopted).toHaveLength(1);
  });

  it('409: nothing reset; the changed plan is shown for review', async () => {
    const h = await loaded();
    h.answers.push(conflict, read(G1, 2, doc('theirs')));
    await h.sync.reset();
    expect(h.status()).toMatchObject({
      kind: 'conflict',
      message: SYNC_TEXT.resetNotDone,
      remote: { revision: 2 },
    });
  });

  it('a confirmed refusal leaves the plan as it was, with a notice', async () => {
    const h = await loaded();
    h.answers.push({
      status: 503,
      body: {
        error: 'The save didn’t go through, and nothing was changed. Try again in a moment.',
        code: 'write_rolled_back',
        outcome: 'not_committed',
      },
    });
    await h.sync.reset();
    expect(h.status()).toEqual({ kind: 'saved' });
    expect(h.notices).toHaveLength(1);
  });

  it('unknown: never repeated; a new generation holding the empty plan means a reset happened', async () => {
    const h = await loaded();
    h.answers.push('network');
    await h.sync.reset();
    expect(h.status()).toMatchObject({ kind: 'reset_unknown', generation: G1, check: 'waiting' });
    h.answers.push(read(G2, 2, emptyAppState()));
    await h.tick();
    expect(h.adopted.at(-1)).toEqual({ state: emptyAppState(), notice: SYNC_TEXT.resetHappened });
    expect(h.writes()).toHaveLength(1);
  });

  it('unknown and the plan is unchanged: the person decides, at the generation they see', async () => {
    const h = await loaded();
    h.answers.push(unknownAnswer());
    await h.sync.reset();
    h.answers.push(read(G1, 1, doc('a')));
    await h.tick();
    expect(h.status()).toMatchObject({
      kind: 'reset_unknown',
      check: 'undetermined',
      remote: { generation: G1 },
    });
    expect(h.writes()).toHaveLength(1);
    h.answers.push(committed(G2, 2));
    await h.sync.resetShown();
    expect(h.writes()[1]).toEqual({ method: 'DELETE', body: { generation: G1 } });
    expect(h.adopted.at(-1)?.notice).toBe(SYNC_TEXT.resetDone);
  });

  it('a "committed" reset that names the same generation is not trusted', async () => {
    const h = await loaded();
    h.answers.push(committed(G1, 2));
    await h.sync.reset();
    expect(h.status()).toMatchObject({ kind: 'reset_unknown' });
  });

  it('is not sent while a save is unknown or in conflict', async () => {
    const h = await loaded();
    h.sync.edited(doc('b'));
    h.answers.push('network');
    await h.tick();
    await h.sync.reset();
    expect(h.writes().map((w) => w.method)).toEqual(['PUT']);
  });
});

describe('disposal', () => {
  let h: Awaited<ReturnType<typeof loaded>>;
  beforeEach(async () => {
    h = await loaded();
  });
  it('cancels pending autosave and rechecks', async () => {
    h.sync.edited(doc('b'));
    h.sync.dispose();
    expect(h.timers).toEqual([]);
  });
});
