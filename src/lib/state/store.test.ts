import { describe, expect, it } from 'vitest';
import { jordanLedger } from '@/lib/golden/jordan';
import { provenanceOf } from '@/lib/profile/facts';
import { MAX_STORED_TURNS, appStateSchema, emptyAppState, type AppState } from './contracts';
import {
  LocalStateStore,
  MemoryStateStore,
  NOTICES,
  STORAGE_KEY,
  createStateStore,
} from './persistence';
import { CLEARED_NOTICE, createAppReducer, letterId, type AppAction } from './reducer';
import { handBuiltPlan, scenarioCPlan, testDeps } from './test-helpers';

class FakeStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
}

function run(actions: AppAction[]) {
  return actions.reduce(createAppReducer(testDeps(handBuiltPlan)), {
    app: emptyAppState(),
    notices: [],
    hydrated: true,
  });
}

function storeWith(raw: string) {
  const storage = new FakeStorage();
  storage.setItem(STORAGE_KEY, raw);
  const notices: string[] = [];
  return { storage, notices, store: new LocalStateStore(storage, (n) => notices.push(n)) };
}

const planned = () =>
  run([
    { type: 'consent', fictionalOnly: true, provider: false },
    { type: 'loadDemo' },
    { type: 'proposePlan', actions: scenarioCPlan() },
    { type: 'decide', id: 'c_travel', decision: 'accepted' },
    { type: 'decide', id: 'c_reserve', decision: 'accepted' },
    {
      type: 'reportContribution',
      id: 'c_reserve',
      amountCents: 200_000,
      operationId: letterId('report'),
      expectedBalanceCents: 1_200_000,
    },
  ]).app;

describe('LocalStateStore', () => {
  it('reload restores the saved state exactly', () => {
    const storage = new FakeStorage();
    const state = planned();
    new LocalStateStore(storage).save(state);
    expect(new LocalStateStore(storage).load()).toEqual(appStateSchema.parse(state));
  });

  it.each([
    ['corrupt JSON', '{not json', NOTICES.corrupt],
    ['an old schema', JSON.stringify({ ...emptyAppState(), schemaVersion: 0 }), NOTICES.schema],
    ['a schema mismatch', JSON.stringify({ ...emptyAppState(), extra: true }), NOTICES.corrupt],
    [
      'an identifier',
      JSON.stringify({
        ...emptyAppState(),
        turns: [{ role: 'user', text: 'my account is 123456789012' }],
      }),
      NOTICES.sensitive,
    ],
    [
      'verified progress',
      JSON.stringify({
        ...emptyAppState(),
        progress: [
          {
            id: 'p_a',
            actionId: 'c_reserve',
            at: '2026-11-01T12:00:00.000Z',
            kind: 'started',
            provenance: 'provider_verified',
            aheadOfPlan: false,
          },
        ],
      }),
      NOTICES.corrupt,
    ],
  ])('discards %s and starts fresh with a notice', (_label, raw, notice) => {
    const { storage, notices, store } = storeWith(raw);
    expect(store.load()).toBeNull();
    expect(notices).toEqual([notice]);
    expect(storage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('does not treat large cent amounts as identifiers', () => {
    const app = planned();
    const big = { ...app, ledger: app.ledger.map((f) => ({ ...f })) };
    const storage = new FakeStorage();
    new LocalStateStore(storage).save(big);
    const raw = storage.getItem(STORAGE_KEY)!.replace('"value":9000000', '"value":900000000');
    const { store, notices } = storeWith(raw);
    expect(store.load()).not.toBeNull();
    expect(notices).toEqual([]);
  });

  it('stores at most 12 turns, each redacted', () => {
    let app: AppState = emptyAppState();
    const reducer = createAppReducer(testDeps());
    let s = { app, notices: [] as string[], hydrated: true };
    for (let i = 0; i < 20; i++)
      s = reducer(s, {
        type: 'addTurn',
        role: 'user',
        text: `turn ${i}: card 4111 1111 1111 1111`,
      });
    app = s.app;
    expect(app.turns).toHaveLength(MAX_STORED_TURNS);
    expect(app.turns[0].text).toBe('turn 8: card [redacted]');
    const storage = new FakeStorage();
    new LocalStateStore(storage).save({
      ...app,
      turns: [...app.turns, { role: 'user', text: 'routing 021000021' }],
    });
    const stored = JSON.parse(storage.getItem(STORAGE_KEY)!) as AppState;
    expect(stored.turns).toHaveLength(MAX_STORED_TURNS);
    expect(stored.turns.at(-1)!.text).toBe('routing [redacted]');
  });

  it('clear-data empties storage', () => {
    const storage = new FakeStorage();
    const store = new LocalStateStore(storage);
    store.save(planned());
    store.clear();
    expect(storage.data.size).toBe(0);
    expect(store.load()).toBeNull();
  });
});

describe('createStateStore', () => {
  it('falls back to memory with a notice when storage is unavailable', () => {
    const notices: string[] = [];
    const throwing = () =>
      ({
        setItem() {
          throw new Error('denied');
        },
      }) as unknown as Storage;
    const store = createStateStore(throwing, (n) => notices.push(n));
    expect(store).toBeInstanceOf(MemoryStateStore);
    expect(notices).toEqual([NOTICES.memoryOnly]);
    store.save(planned());
    expect(store.load()?.actions).toHaveLength(6);
    expect(createStateStore(undefined, (n) => notices.push(n))).toBeInstanceOf(MemoryStateStore);
  });

  it('uses localStorage when it works', () => {
    const storage = new FakeStorage() as unknown as Storage;
    expect(
      createStateStore(
        () => storage,
        () => {},
      ),
    ).toBeInstanceOf(LocalStateStore);
  });
});

describe('app reducer', () => {
  it('rejects illegal decision transitions and leaves state unchanged', () => {
    const s = run([
      { type: 'loadDemo' },
      { type: 'proposePlan', actions: scenarioCPlan() },
      { type: 'decide', id: 'c_travel', decision: 'accepted' },
      { type: 'decide', id: 'c_reserve', decision: 'dismissed' },
    ]);
    const reducer = createAppReducer(testDeps());
    for (const [id, decision] of [
      ['c_travel', 'dismissed'],
      ['c_travel', 'accepted'],
      ['c_reserve', 'accepted'],
      ['missing', 'accepted'],
    ] as const) {
      const after = reducer(s, { type: 'decide', id, decision });
      expect(after.app).toBe(s.app);
      expect(after.notices).toHaveLength(1);
    }
    expect(s.app.actions.find((a) => a.id === 'c_travel')!.history).toEqual([
      expect.objectContaining({ from: 'proposed', to: 'accepted', by: 'user' }),
    ]);
  });

  it('a proposed plan is never pre-accepted, even if the input says so', () => {
    const s = run([
      {
        type: 'proposePlan',
        actions: scenarioCPlan().map((a) => ({ ...a, decision: 'accepted' as const })),
      },
    ]);
    expect(s.app.actions.every((a) => a.decision === 'proposed')).toBe(true);
  });

  it('a contribution report creates a confirmed user_reported_change fact', () => {
    const app = planned();
    const entry = app.progress.at(-1)!;
    const fact = app.ledger.find((f) => f.id === entry.factId)!;
    expect(fact).toMatchObject({
      field: 'emergencySavings',
      value: 1_400_000,
      status: 'confirmed',
      proposedBy: 'user',
      source: { kind: 'manual', ref: 'c_reserve' },
      provenance: 'user_reported_change',
    });
    const previous = app.ledger.find((f) => f.id === 'golden:jordan:emergencySavings')!;
    expect(previous.status).toBe('superseded');
    expect(provenanceOf(previous)).toBe('stated');
    expect(app.events.map((e) => e.type)).toContain('progress_reported');
  });

  it('a reserve report without confirmed emergency cash is rejected, never added to zero', () => {
    const s = run([
      { type: 'proposePlan', actions: scenarioCPlan() },
      { type: 'decide', id: 'c_travel', decision: 'accepted' },
      { type: 'decide', id: 'c_reserve', decision: 'accepted' },
      {
        type: 'reportContribution',
        id: 'c_reserve',
        amountCents: 200_000,
        operationId: letterId('report'),
        expectedBalanceCents: null,
      },
    ]);
    expect(s.app.ledger).toEqual([]);
    expect(s.notices).toEqual(['Confirm your current emergency cash before reporting a change.']);
  });

  it('manual entries are confirmed facts; blanks are simply not entered', () => {
    const s = run([
      {
        type: 'recordManual',
        entries: [{ field: 'takeHomeIncome', value: 850_000, period: 'monthly' }],
      },
    ]);
    expect(s.app.ledger).toHaveLength(1);
    expect(s.app.ledger[0]).toMatchObject({
      status: 'confirmed',
      source: { kind: 'manual' },
      proposedBy: 'user',
    });
  });

  it('conversation facts stay provisional until a batch confirmation', () => {
    const proposed = jordanLedger()
      .slice(0, 3)
      .map((f) => ({
        id: `chat_${f.field}`,
        field: f.field,
        value: f.value,
        period: f.period,
        estimated: false,
        source: { kind: 'conversation' as const },
        proposedBy: 'ai' as const,
        evidence: 'we take home 8500',
      }));
    const s = run([{ type: 'proposeFacts', facts: proposed }]);
    expect(s.app.ledger.every((f) => f.status === 'provisional')).toBe(true);
    const t = createAppReducer(testDeps())(s, {
      type: 'confirmFacts',
      ids: proposed.map((f) => f.id),
    });
    expect(t.app.ledger.every((f) => f.status === 'confirmed' && f.confirmedBy === 'user')).toBe(
      true,
    );
  });

  it('clear wipes state, records the clear and says what cannot be recalled', () => {
    const reducer = createAppReducer(testDeps());
    const s = reducer({ app: planned(), notices: ['old'], hydrated: true }, { type: 'clear' });
    expect({ ...s.app, events: [] }).toEqual(emptyAppState());
    expect(s.app.events.map((e) => e.type)).toEqual(['state_cleared']);
    expect(s.notices).toEqual([CLEARED_NOTICE]);
  });

  it('generated ids never look like identifiers', () => {
    for (let i = 0; i < 200; i++) expect(letterId('fact')).toMatch(/^fact_[a-z]{12}$/);
  });
});
