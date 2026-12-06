import { afterEach, describe, expect, it, vi } from 'vitest';
import { advisorTurnSchema, MODE_LABELS, type ProposedGoal } from '@/lib/advisor/contracts';
import { goalFromProposals, planMonthToCalendar, toIntakeState } from '@/lib/advisor/context';
import { GOLDEN_SCRIPT, SCRIPTED_NOTICE, scriptedTurn } from '@/lib/advisor/script';
import { advisorTurn } from '@/lib/advisor/turn';
import { DEFAULT_ASSUMPTIONS } from '@/lib/finance/assumptions';
import { engineSnapshot } from '@/lib/finance/snapshot';
import { JORDAN_PLAN_START, jordanHomeGoal, jordanLedger } from '@/lib/golden/jordan';
import { emptyState, type IntakeResponse } from '@/lib/intake/contracts';
import { questions } from '@/lib/intake/questions';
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
    expect(t.notice).toMatch(/The AI model timed out; switched to the scripted demo advisor/);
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

describe('opening home goal in natural words (Antigravity UX review of d22d94e)', () => {
  const golden = GOLDEN_SCRIPT[0];
  it.each([
    ['We want to buy a home in about three years', 36],
    ['We want to buy a house in 3 years.', 36],
    ['Hoping to purchase our first home within five years', 60],
    ["I'd like to own a home in about 18 months", 18],
    ['We are saving to buy a place in two years!', 24],
  ])('"%s" starts the home journey with only the stated timeframe', (message, months) => {
    const turn = scriptedTurn(message, 't0')!;
    expect(advisorTurnSchema.parse(turn).mode).toBe('scripted');
    expect(turn.goals).toHaveLength(1);
    const [goal] = turn.goals;
    expect(goal).toMatchObject({ kind: 'home', targetInMonths: months });
    // Nothing that was not said: no amounts, housing costs or facts are invented.
    expect(goal.savedCents).toBeUndefined();
    expect(goal.targetCents).toBeUndefined();
    expect(goal.currentHousingCents).toBeUndefined();
    expect(turn.facts).toEqual([]);
    expect(message).toContain(goal.evidence);
    expect(turn.intents).toEqual([{ type: 'ask', field: 'takeHomeIncome' }]);
    // PR #65: one question, take-home pay; savings toward the home can be added any time.
    expect(turn.reply).toContain(questions.monthlyIncomeCents);
    expect(turn.reply.match(/\?/g)).toHaveLength(1);
  });

  it('keeps a stated saved amount and asks for a missing timeframe', () => {
    const withSaved = scriptedTurn(
      "We'd like to buy a house in 2 years. We've saved $20k for it.",
      't0',
    )!;
    expect(withSaved.goals[0]).toMatchObject({ targetInMonths: 24, savedCents: 2_000_000 });
    expect(withSaved.reply).toContain('$20k already saved toward it');
    const noWhen = scriptedTurn('We want to buy a home someday', 't0')!;
    expect(noWhen.goals[0].targetInMonths).toBeUndefined();
    expect(noWhen.reply).toContain('When would you like to buy?');
  });

  it('the scripted walkthrough continues from a natural opening, with nothing invented', () => {
    const goals = [
      ...scriptedTurn('We want to buy a home in about three years', 't0')!.goals,
      ...discovery.slice(1).flatMap((s, i) => scriptedTurn(s.message, `t${i + 1}`)!.goals),
    ];
    expect(goalFromProposals(goals, JORDAN_PLAN_START, now)).toMatchObject({
      targetCents: 6_000_000,
      savedCents: null,
      targetMonth: '2029-10',
      home: { currentHousingCents: 220_000, ownerHousingCents: 310_000 },
    });
  });

  it('the golden opening message is unchanged', () => {
    const turn = scriptedTurn(golden.message, 't0')!;
    expect(turn.reply).toBe(`${golden.reply} ${golden.ask}`);
    expect(turn.goals[0]).toMatchObject({
      targetInMonths: 36,
      savedCents: 1_500_000,
      evidence: golden.goal!.evidence,
    });
  });

  it.each([
    'We want to retire early',
    'We take home $8,500 a month.',
    "We don't want to buy a house right now",
    'We sold our home last year',
    'We usually get home late on Fridays',
    'I want to buy a car in two years',
    'We want to buy a home in 3 years and we take home $8,500 a month',
  ])('"%s" is not treated as an opening home goal', (message) => {
    expect(scriptedTurn(message, 't0')?.goals ?? []).toEqual([]);
  });
});

describe('opening home goal: Codex review of 8141f22', () => {
  const goalOf = (message: string) => scriptedTurn(message, 't0')?.goals[0];

  it('a timeframe that belongs to another statement is not the home deadline', () => {
    const message = 'We want to buy a home someday. My car loan ends in two years.';
    const turn = scriptedTurn(message, 't0')!;
    expect(turn.goals[0].targetInMonths).toBeUndefined();
    expect(turn.reply).not.toMatch(/two years/);
    expect(turn.reply).toContain('When would you like to buy?');
    expect(
      goalOf('In two years we change jobs, and we want to buy a home')?.targetInMonths,
    ).toBeUndefined();
  });

  it('a negated or hedged saved amount is never proposed; the advisor asks instead', () => {
    const message = "We want to buy a home in three years. We haven't saved $15k toward it yet.";
    const turn = scriptedTurn(message, 't0')!;
    expect(turn.goals[0]).toMatchObject({ targetInMonths: 36 });
    expect(turn.goals[0].savedCents).toBeUndefined();
    expect(turn.reply).not.toContain('$15k');
    expect(turn.reply).toContain("If you've already saved toward it, tell me how much.");
    for (const hedged of [
      'We want to buy a house in 2 years. We have not saved $15k for it.',
      'We want to buy a house in 2 years. We hope we have saved $15k for it by spring.',
      'We want to buy a house in 2 years. Maybe we have saved $15k for it.',
      'We want to buy a house in 2 years. We never saved $15k for it.',
      'We want to buy a house in 2 years. We’ve not saved $15k for it.',
    ])
      expect(goalOf(hedged)?.savedCents).toBeUndefined();
  });

  it('typographic apostrophes negate a wish too, and evidence keeps the original quote style', () => {
    expect(scriptedTurn('We don’t want to buy a house in three years', 't0')?.goals ?? []).toEqual(
      [],
    );
    expect(scriptedTurn('We won’t buy a home in two years', 't0')?.goals ?? []).toEqual([]);
    const message = 'We’d like to buy a home in 3 years. We’ve saved $20k toward it.';
    const goal = goalOf(message)!;
    expect(goal).toMatchObject({ targetInMonths: 36, savedCents: 2_000_000 });
    expect(message).toContain(goal.evidence);
    expect(goal.evidence).toContain('We’ve saved $20k toward it');
  });

  it.each([
    ["We'd like to buy a house in 2 years. We've saved $20k for it.", 24, 2_000_000],
    [
      'We want to buy a home within five years. I have already saved $8,000 toward it.',
      60,
      800_000,
    ],
    ['Buying our first home in about 18 months. We saved $12,500 for the home.', 18, 1_250_000],
  ])('positive: "%s"', (message, months, savedCents) => {
    expect(goalOf(message)).toMatchObject({ targetInMonths: months, savedCents });
  });

  it.each([
    'We want to buy a home in 3 years. My car loan is $18,000.',
    'We want to buy a home in 3 years. We have $12,000 in emergency savings and $90,000 invested.',
    'We want to buy a home in 3 years and we spend $700 on travel.',
    'We want to buy a home in 3 years. We have savings of $12,000.',
  ])('other financial statements are left to structured extraction: "%s"', (message) => {
    expect(scriptedTurn(message, 't0')).toBeNull();
  });
});

describe('opening home goal: Codex review of f754def', () => {
  it.each([
    "We want to buy a home in three years. I've saved $15k for retirement.",
    'We want to buy a home in three years. We have saved $12,000 for emergencies.',
    'We want to buy a home in three years. We’ve saved $12,000 in emergency savings.',
  ])('unrelated saved amounts stay on the structured-extraction path: "%s"', (message) => {
    expect(scriptedTurn(message, 't0')).toBeNull();
  });

  it('negated home savings still asks; affirmative home savings is still proposed', () => {
    const negated = scriptedTurn(
      "We want to buy a home in three years. We haven't saved $15k toward it yet.",
      't0',
    )!;
    expect(negated.goals[0]).toMatchObject({ targetInMonths: 36 });
    expect(negated.goals[0].savedCents).toBeUndefined();
    expect(negated.reply).toContain("If you've already saved toward it, tell me how much.");
    const affirmed = scriptedTurn(
      "We want to buy a home in three years. We've saved $15k toward it.",
      't0',
    )!;
    expect(affirmed.goals[0]).toMatchObject({ targetInMonths: 36, savedCents: 1_500_000 });
  });
});
