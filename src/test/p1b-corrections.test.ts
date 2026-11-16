import { describe, expect, it } from 'vitest';
import { replyActions } from '@/components/advisor/advisor-bridge';
import type { AdvisorTurn } from '@/lib/advisor/contracts';
import { contextFromApp } from '@/lib/advisor/engine-context';
import { correctionTarget } from '@/lib/intake/money-meaning';
import type { IntakeRequest } from '@/lib/intake/contracts';
import { financialFactSchema } from '@/lib/profile/facts';
import type { AppState } from '@/lib/state/contracts';
import { createAppReducer, defaultDeps, type AppAction } from '@/lib/state/reducer';
import { emergencyConfirmed } from './eval/starts';

/**
 * P1b / D2 (docs/specs/POST_LIVE_TEST_IMPROVEMENTS.md): corrections replace or withdraw pending
 * notes only; confirmed values change only through "Looks right". Fictional figures. The guided
 * household's emergency budget is $5,000 a month, so cover = cash / $5,000.
 */
const NOW = new Date('2026-11-16T12:00:00Z');
let n = 0;
const newId = (p: string) => `${p}_${'abcdefghijklmnopqrstuvwxyz'[n++ % 26]}${'xyz'[n % 3]}`;
const reducer = createAppReducer({ ...defaultDeps, now: () => NOW, newId });
const play = (app: AppState, ...actions: AppAction[]) =>
  actions.reduce(reducer, { app, notices: [], hydrated: true }).app;

/** The guided household with no emergency cash on record. */
function household(): AppState {
  const app = emergencyConfirmed();
  const ids = app.ledger.filter((f) => f.field === 'emergencySavings').map((f) => f.id);
  return play(app, { type: 'discardFacts', ids });
}
const note = (id: string, cents: number, evidence: string) => ({
  id,
  field: 'emergencySavings' as const,
  value: cents,
  estimated: false,
  evidence,
  source: { kind: 'conversation' as const, ref: 'turn_a' },
  proposedBy: 'ai' as const,
});
const emergency = (app: AppState) =>
  app.ledger
    .filter((f) => f.field === 'emergencySavings' && f.status !== 'discarded')
    .map((f) => `${f.status} ${f.value}`);
const turnWith = (cents: number, evidence: string): Pick<AdvisorTurn, 'facts' | 'goals'> => ({
  facts: [
    {
      id: 'fact_new',
      field: 'emergencySavings',
      value: cents,
      estimated: false,
      evidence,
      turnId: 'turn_b',
    },
  ],
  goals: [],
});

describe('the reducer keeps one pending note per field', () => {
  it('a correction supersedes the pending note; its evidence stays in the ledger', () => {
    let app = play(household(), {
      type: 'proposeFacts',
      facts: [note('fact_twelve', 1_200_000, 'emergency savings are $12,000')],
    });
    app = play(app, {
      type: 'proposeFacts',
      facts: [note('fact_fifteen', 1_500_000, 'Actually, it’s $15,000')],
    });
    const old = app.ledger.find((f) => f.id === 'fact_twelve')!;
    expect(old).toMatchObject({
      status: 'superseded',
      supersededBy: 'fact_fifteen',
      evidence: 'emergency savings are $12,000',
    });
    expect(old.confirmedAt).toBeUndefined();
    // Preliminary figures use only the active note: $15,000 / $5,000 = 3 months.
    const c = contextFromApp(app);
    expect(c.safety).toMatchObject({ status: 'ready', basis: 'preliminary', monthsCovered: 3 });
    // Nothing is confirmed until Looks right, and then only the current note.
    expect(
      app.ledger.filter((f) => f.status === 'confirmed' && f.field === 'emergencySavings'),
    ).toEqual([]);
    app = play(app, { type: 'confirmFacts', ids: ['fact_fifteen'] });
    expect(emergency(app)).toEqual(['superseded 1200000', 'confirmed 1500000']);
    expect(contextFromApp(app).safety).toMatchObject({ basis: 'confirmed', monthsCovered: 3 });
  });

  it('a superseded note can no longer be confirmed', () => {
    const app = play(
      household(),
      { type: 'proposeFacts', facts: [note('fact_twelve', 1_200_000, '$12,000')] },
      { type: 'proposeFacts', facts: [note('fact_fifteen', 1_500_000, '$15,000')] },
    );
    const after = reducer(
      { app, notices: [], hydrated: true },
      {
        type: 'confirmFacts',
        ids: ['fact_twelve'],
      },
    );
    expect(after.app.ledger).toEqual(app.ledger);
    expect(after.notices.length).toBe(1);
  });

  it('the same value said again adds nothing', () => {
    const app = play(
      household(),
      { type: 'proposeFacts', facts: [note('fact_twelve', 1_200_000, '$12,000')] },
      { type: 'proposeFacts', facts: [note('fact_again', 1_200_000, '$12,000')] },
    );
    expect(emergency(app)).toEqual(['provisional 1200000']);
  });

  it('a confirmed value is never replaced by a pending note', () => {
    let app = play(
      household(),
      { type: 'proposeFacts', facts: [note('fact_twelve', 1_200_000, '$12,000')] },
      { type: 'confirmFacts', ids: ['fact_twelve'] },
      { type: 'proposeFacts', facts: [note('fact_fifteen', 1_500_000, '$15,000')] },
    );
    expect(emergency(app)).toEqual(['confirmed 1200000', 'provisional 1500000']);
    // Confirmed $12,000 stays in use: 2.4 months.
    expect(contextFromApp(app).safety).toMatchObject({ basis: 'confirmed', monthsCovered: 2.4 });
    app = play(app, { type: 'discardFacts', ids: ['fact_fifteen'] });
    expect(emergency(app)).toEqual(['confirmed 1200000']);
  });
});

describe('withdrawal', () => {
  it('withdraws only a pending note, keeping it with its reason', () => {
    let app = play(household(), {
      type: 'proposeFacts',
      facts: [note('fact_twenty', 2_000_000, 'emergency fund is $20,000')],
    });
    app = play(app, {
      type: 'withdrawFacts',
      withdrawals: [{ id: 'fact_twenty', reason: 'wrong_bucket' }],
    });
    expect(app.ledger.find((f) => f.id === 'fact_twenty')).toMatchObject({
      status: 'discarded',
      withdrawnBecause: 'wrong_bucket',
      evidence: 'emergency fund is $20,000',
    });
    expect(contextFromApp(app).safety.status).toBe('needs');
  });

  it('never withdraws a confirmed fact', () => {
    const app = play(
      household(),
      { type: 'proposeFacts', facts: [note('fact_twenty', 2_000_000, '$20,000')] },
      { type: 'confirmFacts', ids: ['fact_twenty'] },
    );
    const after = play(app, {
      type: 'withdrawFacts',
      withdrawals: [{ id: 'fact_twenty', reason: 'wrong_bucket' }],
    });
    expect(after.ledger).toEqual(app.ledger);
  });

  it('a withdrawal reason belongs only on a discarded note', () => {
    const app = play(household(), {
      type: 'proposeFacts',
      facts: [note('fact_twenty', 2_000_000, '$20,000')],
    });
    const f = app.ledger.find((x) => x.id === 'fact_twenty')!;
    expect(financialFactSchema.safeParse({ ...f, withdrawnBecause: 'wrong_bucket' }).success).toBe(
      false,
    );
  });
});

describe('a reply that arrives late never restores older information', () => {
  const pending12 = () =>
    play(household(), {
      type: 'proposeFacts',
      facts: [note('fact_twelve', 1_200_000, 'emergency savings are $12,000')],
    });

  it('the pending note was confirmed meanwhile: the correction is left out, not applied', () => {
    const sent = pending12();
    const now = play(sent, { type: 'confirmFacts', ids: ['fact_twelve'] });
    const r = replyActions(
      turnWith(1_500_000, '$15,000'),
      'Actually, it’s $15,000.',
      NOW,
      sent,
      now,
      newId,
    );
    expect(r.actions).toEqual([]);
    expect(r.stale).toBe(1);
    expect(r.reply).toBe(
      'Your information changed while I was responding, so I didn’t apply the earlier $15,000 correction. Your newer entry remains in place. You can tell me if you’d like to change it.',
    );
  });

  it('a value typed in the form meanwhile is kept', () => {
    const sent = pending12();
    const now = play(sent, {
      type: 'recordManual',
      entries: [{ field: 'emergencySavings', value: 1_400_000 }],
    });
    const r = replyActions(
      turnWith(1_500_000, '$15,000'),
      'Actually, it’s $15,000.',
      NOW,
      sent,
      now,
      newId,
    );
    expect(r.actions).toEqual([]);
    const end = play(now, ...r.actions);
    expect(
      end.ledger.filter((f) => f.status === 'confirmed' && f.field === 'emergencySavings'),
    ).toEqual([expect.objectContaining({ value: 1_400_000 })]);
  });

  it('another correction was made meanwhile: the older reply cannot bring back its value', () => {
    const sent = pending12();
    const now = play(sent, {
      type: 'proposeFacts',
      facts: [note('fact_fourteen', 1_400_000, 'Sorry, I meant $14,000')],
    });
    const r = replyActions(
      turnWith(1_500_000, '$15,000'),
      'Actually, it’s $15,000.',
      NOW,
      sent,
      now,
      newId,
    );
    expect(r.actions).toEqual([]);
    expect(emergency(play(now, ...r.actions))).toEqual([
      'superseded 1200000',
      'provisional 1400000',
    ]);
  });

  it('a pending change rejected meanwhile: a late reply does not restore it', () => {
    const sent = pending12();
    const now = play(sent, { type: 'discardFacts', ids: ['fact_twelve'] });
    const r = replyActions(
      turnWith(1_500_000, '$15,000'),
      'Actually, it’s $15,000.',
      NOW,
      sent,
      now,
      newId,
    );
    expect(r.stale).toBe(1);
  });

  it('a withdrawal of a note confirmed meanwhile is not applied', () => {
    const sent = pending12();
    const now = play(sent, { type: 'confirmFacts', ids: ['fact_twelve'] });
    const r = replyActions(
      { facts: [], goals: [], withdrawals: [{ factId: 'fact_twelve', reason: 'wrong_bucket' }] },
      'Sorry, that $12,000 is for the house.',
      NOW,
      sent,
      now,
      newId,
    );
    expect(r.actions).toEqual([]);
    expect(r.stale).toBe(1);
    expect(r.reply).toMatch(/didn’t apply the earlier note removal./);
    expect(r.reply).not.toMatch(/removed/);
  });

  it('a change to another field meanwhile does not block the correction', () => {
    const sent = pending12();
    const now = play(sent, {
      type: 'recordManual',
      entries: [{ field: 'eligibleInvestments', value: 4_000_000 }],
    });
    const r = replyActions(
      turnWith(1_500_000, 'Actually, it’s $15,000'),
      'Actually, it’s $15,000.',
      NOW,
      sent,
      now,
      newId,
    );
    expect(r.stale).toBe(0);
    expect(r.reply).toBeNull();
    const end = play(now, ...r.actions);
    expect(emergency(end)).toEqual(['superseded 1200000', 'provisional 1500000']);
    expect(end.ledger.find((f) => f.field === 'eligibleInvestments')?.value).toBe(4_000_000);
  });
});

describe('what a short correction refers to', () => {
  const fact = (id: string, field: string, value: number, evidence: string) => ({
    id,
    field,
    value,
    evidence,
    turnId: 't',
    status: 'proposed',
    estimated: false,
    source: 'user_report',
  });
  const input = (message: string, previous: string, facts: object[]) =>
    ({
      message,
      history: [
        { role: 'user', text: previous },
        { role: 'model', text: 'Noted.' },
      ],
      state: { facts, goals: [] },
    }) as unknown as Pick<IntakeRequest, 'message' | 'history' | 'state'>;
  const twelve = fact('f1', 'emergencySavingsCents', 1_200_000, 'emergency savings are $12,000');

  it('the one amount the previous message noted', () =>
    expect(
      correctionTarget(
        input('Actually, it’s $15,000.', 'Our emergency savings are $12,000.', [twelve]),
      ),
    ).toEqual({
      kind: 'field',
      field: 'emergencySavingsCents',
      previousCents: 1_200_000,
      status: 'proposed',
    }));

  it('several amounts: which one is asked', () =>
    expect(
      correctionTarget(
        input(
          'Actually, it’s $15,000.',
          'Our emergency savings are $12,000 and our investments are $40,000.',
          [twelve, fact('f2', 'eligibleInvestmentsCents', 4_000_000, 'investments are $40,000')],
        ),
      ),
    ).toEqual({ kind: 'several' }));

  for (const message of [
    'It’s $15,000.', // no correction words
    'Actually, our investments are $15,000.', // names its own field
    'Actually, it might be $15,000.', // not said as fact
    'Actually, it’s $15,000 or $16,000.', // two amounts
  ])
    it(`nothing for “${message}”`, () =>
      expect(correctionTarget(input(message, 'Our emergency savings are $12,000.', [twelve]))).toBe(
        null,
      ));

  it('nothing when the amount was noted earlier than the previous message', () =>
    expect(
      correctionTarget(input('Actually, it’s $15,000.', 'What should we do next?', [twelve])),
    ).toBe(null));
});
