import { describe, expect, it } from 'vitest';
import { contextFromApp, type AdvisorContext } from '@/lib/advisor/engine-context';
import { requestLine } from '@/lib/advisor/requests';
import { scriptedTurn } from '@/lib/advisor/script';
import { toAdvisorState } from '@/lib/advisor/state-wire';
import { contextAfterTurn } from '@/lib/advisor/turn';
import { questions } from '@/lib/intake/discovery';
import { boundProse, contradictsAnswer, type ProseAdjustment } from '@/lib/intake/grounding';
import {
  ANSWER_ROOM,
  CONFIRMED_BASIS,
  PRELIMINARY_BASIS,
  answerLine,
  answerTopic,
  askedMonthlyAmount,
  pendingAcknowledgement,
} from '@/lib/intake/response-selection';
import { money } from '@/components/format';
import { emptyAppState } from '@/lib/state/contracts';
import {
  emergencyAccepted,
  emergencyConfirmed,
  homeConfirmed,
  retirementConfirmed,
} from './eval/starts';

/**
 * P2 (docs/specs/POST_LIVE_TEST_IMPROVEMENTS.md): the app answers a small set of questions with
 * its own engine figures. Every expected figure below is read from the engine view, never typed
 * in, so these tests check the template restates the engine rather than any particular number.
 */
const ctx = (app = emergencyConfirmed(), custom: number | null = null) =>
  contextFromApp(app, custom);
const ready = <T extends { status: string }>(s: T) => s as Extract<T, { status: 'ready' }>;

describe('which questions get an answer line', () => {
  for (const [message, topic] of [
    ['How long until the reserve is full?', 'reserve_timeline'],
    ['When will we reach our emergency savings target?', 'reserve_timeline'],
    ['How long until the emergency fund is full at $700 a month?', 'reserve_timeline'],
    ['When can we buy the house?', 'home_timeline'],
    ['How late would the home purchase be?', 'home_timeline'],
    ['Should we fill the reserve first or buy the house first?', 'home_compare'],
    ['What is the difference between option A and option B?', 'home_compare'],
    ['How many months does our emergency cash cover?', 'coverage'],
    ['Our emergency savings are now $15,000. How many months does that cover?', 'coverage'],
    ['How long would our savings last?', 'coverage'],
    ['What can our investments cover?', 'investments'],
    ['How much can we save each month?', 'capacity'],
  ] as const)
    it(`“${message}” → ${topic}`, () => expect(answerTopic(message)).toBe(topic));

  for (const message of [
    'We can put $1,000 a month toward the emergency fund.',
    'We want to build up our emergency savings.',
    'We would love to buy a house in three years.',
    'I moved $1,000 into emergency savings this month.',
    'Our investments are $80,000.',
  ])
    it(`no answer line for “${message}”`, () => expect(answerTopic(message)).toBeNull());

  it('investments are not emergency cash', () => {
    expect(answerTopic('How long would our investments last?')).not.toBe('coverage');
  });

  it('a statement is never a question, so it is never tried as an option', () => {
    expect(answerTopic('We can put $1,000 a month toward the emergency fund.')).toBeNull();
    expect(askedMonthlyAmount('We save $700 a month. How long until the reserve is full?')).toBe(
      null,
    );
    expect(askedMonthlyAmount('How long until the emergency fund is full at $700 a month?')).toBe(
      '$700',
    );
    // Two amounts: which to time is unclear, so none is tried.
    expect(
      askedMonthlyAmount('How long until the reserve is full at $700 a month or $900 a month?'),
    ).toBeNull();
  });
});

describe('answer lines restate the engine view', () => {
  it('emergency timeline: the chosen option’s months and the Safety target', () => {
    const c = ctx(emergencyAccepted());
    const s = ready(c.safety);
    const o = c.options!.kind === 'emergency' ? c.options!.options : [];
    const chosen = o.find((x) => x.id === c.plan!.chosenOptionId)!;
    const line = answerLine('How long until the reserve is full?', c)!;
    expect(line).toContain(
      `At ${money(chosen.monthlyCents)} a month, you’d reach your ${money(s.reserveTargetCents)} emergency savings target in about ${chosen.targetReachedInMonths} months.`,
    );
    expect(line.endsWith(CONFIRMED_BASIS)).toBe(true);
  });

  it('an amount tried this turn is the one timed', () => {
    const c = ctx(emergencyConfirmed(), 100_000);
    const custom = (c.options!.kind === 'emergency' ? c.options!.options : []).find(
      (x) => x.monthlyCents === 100_000,
    )!;
    expect(custom.targetReachedInMonths).toBeGreaterThan(0);
    expect(
      answerLine('What if we saved $1,000 a month? How long until the reserve is full?', c),
    ).toContain(`in about ${custom.targetReachedInMonths} months`);
  });

  it('home A/B: each option’s home month, reserve month and coverage after purchase', () => {
    const c = ctx(homeConfirmed());
    const rows = c.options!.kind === 'home' ? c.options!.options : [];
    const line = answerLine('Should we fill the reserve first or buy the house first?', c)!;
    for (const id of ['A', 'B']) {
      const r = rows.find((x) => x.id === id)!;
      expect(line).toContain(`home cash ready in month ${r.homeCashReadyMonth}`);
    }
    const a = rows.find((x) => x.id === 'A')!;
    expect(line).toContain(`the reserve full in month ${a.reserveFullMonth}`);
    expect(line).toContain(`about ${a.monthsCoveredAfterPurchase!.toFixed(1)} months`);
    // A statement of fact, not a recommendation, and nothing is chosen.
    expect(line).toContain('Which matters more is your decision');
    expect(line).not.toMatch(/\byou should\b|\brecommend/i);
  });

  it('coverage, investments and savings capacity use their sections’ figures', () => {
    const c = ctx();
    const s = ready(c.safety);
    expect(answerLine('How many months does our emergency cash cover?', c)).toContain(
      `covers about ${s.monthsCovered.toFixed(1)} months`,
    );
    expect(answerLine('How much can we save each month?', c)).toContain(
      `about ${money(c.today.availableToSaveCents!)} a month is available to save`,
    );
    const r = ctx(retirementConfirmed());
    const f = ready(r.freedom);
    const line = answerLine('What can our investments cover?', r)!;
    expect(line).toContain(`${r.withdrawalRatePercent}% withdrawal rate`);
    expect(line).toContain(`about ${f.lifestyleCoverageMonthsPerYear.toFixed(1)} months a year`);
    expect(line).toContain('not a forecast or a guarantee');
  });

  it('missing inputs are named, and no figure is given', () => {
    const c = ctx(emptyAppState());
    for (const q of [
      'How long until the reserve is full?',
      'How many months does our emergency cash cover?',
      'What can our investments cover?',
      'How much can we save each month?',
      'When can we buy the house?',
    ]) {
      const line = answerLine(q, c)!;
      expect(line).toMatch(/^I can’t /);
      expect(line).not.toMatch(/\d/);
    }
    expect(answerLine('How long until the reserve is full?', c)).toContain(
      'It still needs emergency cash',
    );
  });

  it('every line fits the room kept for it', () => {
    const states: AdvisorContext[] = [
      ctx(),
      ctx(emergencyAccepted()),
      ctx(homeConfirmed()),
      ctx(retirementConfirmed(), 150_000),
      ctx(emptyAppState()),
    ];
    for (const c of states)
      for (const q of [
        'How long until the reserve is full?',
        'What is the difference between option A and option C?',
        'Should we fill the reserve first or buy the house first?',
        'When can we buy the house?',
        'How many months does our emergency cash cover?',
        'What if we invested $1,500 a month? What would our investments cover?',
        'How much can we save each month?',
      ]) {
        const line = answerLine(q, c);
        if (line) expect(line.length).toBeLessThanOrEqual(ANSWER_ROOM);
      }
  });

  it('no engine view, no line (the older intake page)', () => {
    expect(answerLine('How long until the reserve is full?', null)).toBeNull();
  });
});

describe('same-turn notes: the server copy the answer is built from', () => {
  const turnWith = (facts: Parameters<typeof contextAfterTurn>[0]['facts']) => ({
    facts,
    goals: [],
    intents: [],
  });

  it('adds this turn’s notes as provisional, labelled preliminary, without touching the wire', () => {
    const wire = toAdvisorState(emptyAppState())!;
    const before = JSON.stringify(wire);
    const message =
      'We take home $8,500 a month. Necessities are $4,000 a month, other bills $500 a month and meals out $1,000 a month. We have $12,000 in emergency savings.';
    const fact = (id: string, field: string, value: number, evidence: string, period = true) => ({
      id,
      field: field as never,
      value,
      ...(period ? { period: 'monthly' as const } : {}),
      estimated: false,
      evidence,
      turnId: 'turn_a',
    });
    const c = contextAfterTurn(
      turnWith([
        fact('fact_a', 'takeHomeIncome', 850_000, 'We take home $8,500 a month'),
        fact('fact_b', 'essentialSpending', 400_000, 'Necessities are $4,000 a month'),
        fact('fact_c', 'committedSpending', 50_000, 'other bills $500 a month'),
        fact('fact_d', 'diningEntertainmentSpending', 100_000, 'meals out $1,000 a month'),
        fact(
          'fact_e',
          'emergencySavings',
          1_200_000,
          'We have $12,000 in emergency savings',
          false,
        ),
      ]),
      { message, turnId: 'turn_a', providerConsent: false, advisor: wire },
      new Date('2026-11-02T12:00:00Z'),
    )!;
    expect(c.safety.status).toBe('ready');
    expect(ready(c.safety).basis).toBe('preliminary');
    expect(answerLine(`${message} How many months does that cover?`, c)).toContain(
      PRELIMINARY_BASIS,
    );
    expect(JSON.stringify(wire)).toBe(before);
  });

  it('a note the person did not say in this message is never added', () => {
    const wire = toAdvisorState(emergencyConfirmed())!;
    const c = contextAfterTurn(
      turnWith([
        {
          id: 'fact_a',
          field: 'emergencySavings' as never,
          value: 9_900_000,
          estimated: false,
          evidence: 'We have $99,000 saved',
          turnId: 'turn_a',
        },
      ]),
      {
        message: 'How many months does it cover?',
        turnId: 'turn_a',
        providerConsent: false,
        advisor: wire,
      },
      new Date('2026-11-02T12:00:00Z'),
    )!;
    expect(ready(c.safety).emergencySavingsCents).toBe(1_200_000);
    expect(ready(c.safety).basis).toBe('confirmed');
  });

  it('no advisor state, no copy', () => {
    expect(
      contextAfterTurn(
        turnWith([]),
        { message: 'x', turnId: 't', providerConsent: false },
        new Date(),
      ),
    ).toBeNull();
  });
});

describe('model prose may not contradict the answer line', () => {
  for (const s of [
    'I cannot calculate a specific payoff month for either path.',
    'I can’t calculate exactly when the reserve will be full.',
    'It is not possible to determine a specific month for that.',
    'I am not able to tell you how much that adds without a projection.',
    'I’m unable to estimate the timeline.',
    'It could take about a year at a steady pace.',
    'You might get there in a few months.',
  ])
    it(`dropped when answered: “${s}”`, () => {
      expect(contradictsAnswer(s)).toBe(true);
      const adjustments = new Set<ProseAdjustment>();
      expect(boundProse(s, [], adjustments, { answered: true })).toBe('');
      expect(adjustments.has('contradicts_answer')).toBe(true);
    });

  it('kept when the app gives no answer line', () => {
    const s = 'I can’t calculate exactly when the reserve will be full.';
    expect(boundProse(s, [], new Set(), { answered: false })).toBe(s);
  });

  it('qualitative tradeoffs survive', () => {
    const s = 'Filling the reserve first keeps you safer but delays the home.';
    expect(contradictsAnswer(s)).toBe(false);
    expect(boundProse(s, [], new Set(), { answered: true })).toBe(s);
  });

  it('the app’s own deterministic lines never read as a contradiction', () => {
    const own = [
      ...Object.values(questions),
      pendingAcknowledgement([
        {
          id: 'f',
          field: 'debtRatePercent',
          value: 24,
          evidence: '24%',
          turnId: 't',
          status: 'proposed',
          estimated: false,
          source: 'user_report',
        },
      ]),
      ...(['compare', 'try_amount', 'propose_actions', 'draft_accept', 'draft_report'] as const)
        .map((type) => requestLine({ type } as never))
        .filter((l): l is string => l !== null),
    ];
    for (const text of own) expect(contradictsAnswer(text)).toBe(false);
  });
});

describe('the scripted advisor does not swallow questions', () => {
  it('“When can we buy the house?” is not a new home goal', () => {
    expect(scriptedTurn('When can we buy the house?', 'turn_a')).toBeNull();
  });
  it('the opening home goal still works', () => {
    expect(scriptedTurn('We want to buy a house in 3 years.', 'turn_a')?.goals).toHaveLength(1);
  });
});

describe('Codex PR #56 P1: a named home option is the one answered', () => {
  // Figures written out from the golden home comparison, not read back through answerLine.
  it('option B: month 30, six months before the target month', () => {
    expect(answerLine('When will the home cash be ready on option B?', ctx(homeConfirmed()))).toBe(
      `On option B (home first, reserve unchanged), the home cash is ready in month 30, 6 months before your target month. ${CONFIRMED_BASIS}`,
    );
  });

  it('no option named: option A, as before', () => {
    expect(answerLine('When can we buy the house?', ctx(homeConfirmed()))).toMatch(
      /^On option A \(current path: reserve, then home\), the home cash is ready in month 42, 6 months after your target month\./,
    );
  });

  it('a named option that is not ready is said so, never replaced', () => {
    const c = ctx(homeConfirmed());
    const o = c.options as Extract<AdvisorContext['options'], { kind: 'home' }>;
    const notReady: AdvisorContext = {
      ...c,
      options: {
        ...o,
        options: o.options.map((x) =>
          x.id === 'B' ? { ...x, status: 'invalid', homeCashReadyMonth: null, basis: null } : x,
        ),
      },
    };
    const line = answerLine('When will the home cash be ready on option B?', notReady)!;
    expect(line).toMatch(/^Option B .*isn’t available yet/);
    expect(line).not.toMatch(/\bmonth \d/);
  });

  it('an option that does not exist is said so', () => {
    const line = answerLine('When will the home cash be ready on option E?', ctx(homeConfirmed()))!;
    expect(line).toMatch(/^Option E isn’t one of your current options/);
    expect(line).not.toMatch(/\d/);
  });
});
