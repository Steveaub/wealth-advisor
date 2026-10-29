import { afterEach, describe, expect, it, vi } from 'vitest';
import { advisorTurnSchema, MODE_LABELS, type ProposedGoal } from '@/lib/advisor/contracts';
import { goalFromProposals, planMonthToCalendar, toIntakeState } from '@/lib/advisor/context';
import { GOLDEN_SCRIPT, HOME_GOAL_ID, SCRIPTED_NOTICE, scriptedTurn } from '@/lib/advisor/script';
import { advisorTurn } from '@/lib/advisor/turn';
import { DEFAULT_ASSUMPTIONS } from '@/lib/finance/assumptions';
import { engineSnapshot } from '@/lib/finance/snapshot';
import { JORDAN_PLAN_START, jordanHomeGoal, jordanLedger } from '@/lib/golden/jordan';
import { emptyState, type IntakeResponse } from '@/lib/intake/contracts';
import { confirmFact, proposeFact, type FinancialFact } from '@/lib/profile/facts';
import { toPlanningInputs } from '@/lib/profile/planning';
import { resolveFacts } from '@/lib/profile/resolve';

const now = new Date('2026-11-01T12:00:00Z');
const discovery = GOLDEN_SCRIPT.slice(0, 4);

/** Plays the scripted discovery and confirms every proposal, as a person pressing Looks right. */
function playDiscovery() {
  let ledger: FinancialFact[] = [];
  const goals: ProposedGoal[] = [];
  discovery.forEach((step, i) => {
    const turn = scriptedTurn(step.message, `t${i}`)!;
    expect(advisorTurnSchema.parse(turn).mode).toBe('scripted');
    for (const f of turn.facts) {
      const { turnId, ...rest } = f;
      ledger = proposeFact(
        ledger,
        { ...rest, source: { kind: 'conversation', ref: turnId }, proposedBy: 'ai' },
        now,
      );
      ledger = confirmFact(ledger, f.id, now);
    }
    goals.push(...turn.goals);
  });
  const goal = {
    ...goalFromProposals(goals, JORDAN_PLAN_START, now),
    status: 'confirmed' as const,
    confirmedAt: now.toISOString(),
    id: 'golden:jordan:home',
  };
  return { ledger, goal };
}
const snap = (ledger: FinancialFact[], goal = jordanHomeGoal()) =>
  engineSnapshot(
    toPlanningInputs(resolveFacts(ledger), [goal], DEFAULT_ASSUMPTIONS, {
      planStart: JORDAN_PLAN_START,
    }),
  );

describe('scripted golden walkthrough (spec §2.4 S2, §10)', () => {
  it('captures every golden input in four messages and reproduces the golden results', () => {
    const { ledger, goal } = playDiscovery();
    expect(goal).toMatchObject({
      targetCents: 6_000_000,
      savedCents: 1_500_000,
      targetMonth: '2029-10',
      home: { currentHousingCents: 220_000, ownerHousingCents: 310_000 },
    });
    const scripted = snap(ledger, goal);
    const fixture = snap(jordanLedger());
    expect(scripted.today).toEqual(fixture.today);
    expect(scripted.safety.status === 'ready' && scripted.safety.input).toEqual(
      fixture.safety.status === 'ready' && fixture.safety.input,
    );
    expect(scripted.freedom.status === 'ready' && scripted.freedom.input).toEqual(
      fixture.freedom.status === 'ready' && fixture.freedom.input,
    );
    expect(scripted.goals?.reachedMonth).toEqual(fixture.goals?.reachedMonth);
  });

  it('quotes exact evidence and restates only figures the person gave', () => {
    for (const [i, step] of GOLDEN_SCRIPT.entries()) {
      const turn = scriptedTurn(step.message, `t${i}`)!;
      for (const e of [...turn.facts, ...turn.goals]) expect(step.message).toContain(e.evidence);
      const said = new Set(step.message.match(/\d[\d,]*/g) ?? []);
      for (const n of turn.reply.match(/\d[\d,]*/g) ?? []) expect(said).toContain(n);
      expect(turn.notice).toBe(SCRIPTED_NOTICE);
      expect(turn.reply).not.toMatch(/\bshould\b|guarantee|transfer(red)?\b/i);
    }
  });

  it('matches regardless of spacing, quote style and final punctuation', () => {
    const curly = GOLDEN_SCRIPT[0].message.replace(/'/g, '’');
    expect(scriptedTurn(`  ${GOLDEN_SCRIPT[4].message.replace('?', '')}  `, 'x')?.intents).toEqual([
      { type: 'compare', scenarioIds: ['A', 'B', 'C', 'D'] },
    ]);
    // Evidence must stay an exact quote, so a curly-quote message yields no facts it cannot quote.
    const turn = scriptedTurn(curly, 'x');
    expect(turn === null || turn.goals.every((g) => curly.includes(g.evidence))).toBe(true);
  });

  it('handles corrections and the debt rate, and nothing else', () => {
    expect(scriptedTurn('Actually necessities are $4,200.', 'c')?.facts).toEqual([
      expect.objectContaining({ field: 'essentialSpending', value: 420_000, period: 'monthly' }),
    ]);
    expect(scriptedTurn('The car loan is 9%.', 'r')?.facts).toEqual([
      expect.objectContaining({ field: 'debtInterestRate', value: 9 }),
    ]);
    expect(scriptedTurn('What is the weather like?', 'n')).toBeNull();
  });

  it('plan months map to calendar months and the request context validates', () => {
    expect(planMonthToCalendar('2026-11', 1)).toBe('2026-11');
    expect(planMonthToCalendar('2026-11', 36)).toBe('2029-10');
    const state = toIntakeState(jordanLedger(), [jordanHomeGoal()]);
    expect(state.facts.find((f) => f.field === 'monthlyRetirementSpendingCents')?.value).toBe(
      833_333,
    );
    expect(state.goals).toHaveLength(1);
  });
});

describe('mode selection and labels (spec §4.6)', () => {
  const local: IntakeResponse = {
    mode: 'local',
    notice: 'Local mode',
    reply: 'Local reply',
    facts: [],
    goals: [],
  };
  const message = GOLDEN_SCRIPT[0].message;

  it('scripted answers a scripted message without claiming AI or a fallback', () => {
    const t = advisorTurn(local, { message, turnId: 't', providerConsent: false });
    expect(t.mode).toBe('scripted');
    expect(t.fallbackReason).toBeUndefined();
    expect(MODE_LABELS[t.mode]).toBe('Scripted demo advisor');
  });

  it('a failed Gemini request falls back to the script with its reason shown', () => {
    const t = advisorTurn(
      { ...local, fallbackReason: 'timeout' },
      { message, turnId: 't', providerConsent: true },
    );
    expect(t).toMatchObject({ mode: 'scripted', fallbackReason: 'timeout' });
    expect(t.notice).toMatch(/Gemini timed out; switched to the scripted demo advisor/);
    expect(t.notice).toMatch(/No AI model wrote this reply/);
  });

  it('an unscripted message stays local; Gemini answers stay Gemini', () => {
    expect(
      advisorTurn(local, { message: 'Hello there', turnId: 't', providerConsent: false }).mode,
    ).toBe('local');
    expect(
      advisorTurn({ ...local, mode: 'gemini' }, { message, turnId: 't', providerConsent: true })
        .mode,
    ).toBe('gemini');
  });
});

describe('/api/advisor', () => {
  afterEach(() => vi.unstubAllEnvs());
  const request = (body: object, origin = 'http://localhost:3000') =>
    new Request('http://localhost:3000/api/advisor', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const payload = (message: string, providerConsent = false) => ({
    message,
    turnId: 't1',
    history: [],
    state: emptyState(),
    consent: true,
    providerConsent,
  });

  it('runs the whole golden script with no API key, labeled scripted', async () => {
    vi.resetModules();
    vi.stubEnv('GEMINI_API_KEY', '');
    const { POST } = await import('@/app/api/advisor/route');
    for (const step of GOLDEN_SCRIPT) {
      const res = await POST(request(payload(step.message, true)));
      expect(res.status).toBe(200);
      const turn = advisorTurnSchema.parse(await res.json());
      expect(turn.mode).toBe('scripted');
      expect(turn.fallbackReason).toBe('not_configured');
    }
  });

  it('keeps every intake guard', async () => {
    vi.resetModules();
    const { POST } = await import('@/app/api/advisor/route');
    expect((await POST(request(payload('hi'), 'https://other.invalid'))).status).toBe(403);
    expect((await POST(request({ ...payload('hi'), consent: false }))).status).toBe(400);
    expect((await POST(request(payload('my password: hunter2')))).status).toBe(400);
  });
});
