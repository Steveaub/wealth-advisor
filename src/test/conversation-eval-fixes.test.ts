import { afterEach, describe, expect, it, vi } from 'vitest';
import { contextFromApp } from '@/lib/advisor/engine-context';
import { validateRequests } from '@/lib/advisor/requests';
import { advisorRequestBody } from '@/lib/advisor/state-wire';
import { advisorTurn } from '@/lib/advisor/turn';
import { emptyState, requestSchema } from '@/lib/intake/contracts';
import { localDiscovery, proposedFact } from '@/lib/intake/discovery';
import { isContribution, moneyExpressions } from '@/lib/intake/money-meaning';
import { boundProse, claimsAction, type ProseAdjustment } from '@/lib/intake/grounding';
import type { AppState } from '@/lib/state/contracts';
import { emergencyAccepted, emergencyProposed, retirementConfirmed } from './eval/starts';

/**
 * Regressions for what the conversation evaluation found (Natural Conversations PR 3). Each was
 * a real failure in the first evaluation run; see docs/CONVERSATION_EVAL.md.
 */

afterEach(() => vi.restoreAllMocks());

const intakeRequest = (message: string) => ({
  message,
  turnId: 'turn_e',
  history: [],
  state: emptyState(),
  consent: true as const,
  providerConsent: false,
});

const advisorRequest = (app: AppState, message: string) =>
  requestSchema.parse(JSON.parse(advisorRequestBody(intakeRequest(message), app)));

describe('a contribution is never proposed as a balance, with or without a plan step', () => {
  it('finds amounts introduced by a money-moving verb, and only those', () => {
    const moved = (message: string) =>
      moneyExpressions(message)
        .filter(isContribution)
        .map((e) => e.cents);
    expect(moved('I moved $1,500 into emergency savings this month')).toEqual([150_000]);
    expect(moved('I invested $18,000 this year')).toEqual([1_800_000]);
    expect(moved('we put another $1,000 in the fund')).toEqual([100_000]);
    expect(moved('We have $90,000 invested')).toEqual([]);
    expect(moved('Our emergency fund is $12,000')).toEqual([]);
    expect(moved("We've saved $15k toward it")).toEqual([]);
  });

  it('local: “I invested $500 this month” with no investment step proposes no balance', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const app = retirementConfirmed();
    const message = 'I invested $500 this month.';
    const turn = advisorTurn(
      localDiscovery(advisorRequest(app, message)),
      advisorRequest(app, message),
    );
    expect(turn.facts.filter((f) => f.field === 'eligibleInvestments')).toEqual([]);
    expect(turn.intents).toEqual([]);
    // Nothing is left to review, so the reply never says notes were made.
    expect(turn.reply).not.toMatch(/made notes/);
  });

  it('Gemini: a model filing the deposit as the new balance is dropped', () => {
    const message = 'I put $500 into our emergency savings today.';
    expect(
      proposedFact(
        intakeRequest(message),
        'emergencySavingsCents',
        '$500',
        '$500 into our emergency savings',
      ),
    ).toBeNull();
  });

  it('a different balance in the same message stays', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const app = retirementConfirmed();
    const message = 'Our investments are $95,000, and I invested $500 this month.';
    const turn = advisorTurn(
      localDiscovery(advisorRequest(app, message)),
      advisorRequest(app, message),
    );
    expect(turn.facts.map((f) => [f.field, f.value])).toContainEqual([
      'eligibleInvestments',
      9_500_000,
    ]);
  });
});

describe('money meaning: edges the review pointed toward', () => {
  const balance = (message: string, raw: string) =>
    proposedFact(intakeRequest(message), 'emergencySavingsCents', raw, raw);
  const income = (message: string, raw: string) =>
    proposedFact(intakeRequest(message), 'monthlyIncomeCents', raw, raw);

  it.each([
    'We take home $48,000/yr',
    'We take home $48,000 annually',
    'Our annual take-home is $48,000',
    'Each year we take home $48,000',
    'We take home $2,000 every two weeks',
    'We take home $2,000 biweekly',
  ])('%s is not monthly', (message) => {
    const raw = /\$[\d,]+/.exec(message)![0];
    expect(income(message, raw)).toBeNull();
  });

  it.each([
    '$8,500 a month pretax take home',
    'My salary is $8,500 a month',
    'We take home $8,500',
  ])('%s has no usable basis or period', (message) => expect(income(message, '$8,500')).toBeNull());

  it('an answer to “what do you take home each month?” carries that meaning', () => {
    const request = {
      ...intakeRequest('About $8,500.'),
      history: [
        {
          role: 'model' as const,
          text: 'About how much does your household take home each month, after tax?',
        },
      ],
    };
    expect(proposedFact(request, 'monthlyIncomeCents', '$8,500', '$8,500')?.value).toBe(850_000);
  });

  it.each([
    "I'm putting $500 into emergency savings",
    'We need $500 in emergency savings',
    'I withdrew $500 from emergency savings',
    'I do not have $500 in emergency savings',
    '$500 a month goes to emergency savings',
  ])('%s is not an emergency balance', (message) => {
    expect(balance(message, '$500')).toBeNull();
  });

  it('a withdrawal is never reported as a contribution', () => {
    const { intents, dropped } = validateRequests(
      [{ type: 'draft_report', stepId: 'planned:reserve', evidence: '$500' }],
      contextFromApp(emergencyAccepted()),
      'I withdrew $500 from emergency savings',
    );
    expect(intents).toEqual([]);
    expect(dropped).toEqual(['not_a_report']);
  });

  it('claims stay claims however they are hedged; true statements stay', () => {
    for (const s of [
      'I went ahead and accepted the step.',
      'Your contribution went through.',
      'Successfully recorded.',
      'No worries, your plan is accepted.',
      'Your contribution is recorded, and you can change it if needed.',
    ])
      expect(claimsAction(s), s).toBe(true);
    const one = (accepted: boolean, contributions: number[] = []) => ({
      steps: [{ bucket: 'reserve' as const, accepted, contributions }],
    });
    expect(claimsAction('Your step is accepted.', one(true))).toBe(false);
    expect(claimsAction('Your step is accepted.', one(false, [50_000]))).toBe(true);
    expect(claimsAction('I accepted your step.', one(true, [50_000]))).toBe(true);
    expect(claimsAction('Your transfer was completed.', one(true, [50_000]))).toBe(true);
    expect(claimsAction('Your $500 contribution is recorded.', one(true, [50_000]))).toBe(false);
    expect(claimsAction('After you click Report, your contribution is recorded.')).toBe(false);
  });
});

describe('the local matcher reads a balance only right after its name', () => {
  const emergency = (message: string) =>
    localDiscovery(intakeRequest(message)).facts.find((f) => f.field === 'emergencySavingsCents')
      ?.value;

  it('never reaches across a clause for an amount', () => {
    // PR #65: each amount is read in its own clause, so the balance is the $12,000, never the
    // $1,500 set aside in the next clause.
    expect(emergency('We have $12,000 in an emergency fund and can save $1,500 a month.')).toBe(
      1_200_000,
    );
    expect(emergency('12k in the emergency fund, we save 1.5k a month')).not.toBe(150_000);
  });

  it('still reads the plain phrasings', () => {
    expect(emergency('Our emergency fund is $12,000.')).toBe(1_200_000);
    expect(emergency('Actually our emergency savings are $10,000, not $12,000.')).toBe(1_000_000);
    expect(emergency('emergency savings: $9,000')).toBe(900_000);
    expect(emergency('Our emergency fund has about $8,000 in it')).toBe(800_000);
  });
});

describe('monthly fields refuse other periods and gross pay, whoever proposed them', () => {
  const fact = (field: Parameters<typeof proposedFact>[1], raw: string, message: string) =>
    proposedFact(intakeRequest(message), field, raw, message);

  it('an annual, weekly or per-paycheck figure is never a monthly one', () => {
    expect(fact('monthlyIncomeCents', '$120,000', '$120,000 a year before tax')).toBeNull();
    expect(fact('monthlyEssentialsCents', '$900', '$900 a week on essentials')).toBeNull();
    expect(fact('monthlySavingsCents', '$500', 'we save $500 per paycheck')).toBeNull();
    expect(fact('monthlyIncomeCents', '$96,000', 'take home $96,000 each year')).toBeNull();
  });

  it('a gross or pre-tax figure is never take-home pay', () => {
    expect(fact('monthlyIncomeCents', '$9,000', 'gross pay is $9,000 a month')).toBeNull();
    expect(fact('monthlyIncomeCents', '$9,000', '$9,000 a month pre-tax')).toBeNull();
  });

  it('a plain monthly take-home figure is still proposed', () => {
    expect(fact('monthlyIncomeCents', '$8,500', 'take home $8,500 a month')?.value).toBe(850_000);
  });
});

describe('an accept card needs the person to ask to accept', () => {
  const stepId = 'planned:reserve';
  const check = (message: string) =>
    validateRequests(
      [{ type: 'draft_accept', stepId }],
      contextFromApp(emergencyProposed()),
      message,
    );

  it('a question about the step brings up no card', () => {
    expect(check('What does this step actually mean for us?')).toEqual({
      intents: [],
      dropped: ['not_asked'],
    });
  });

  it('a negated request brings up no card', () => {
    expect(check("Don't accept it yet.").intents).toEqual([]);
  });

  it('asking to accept still brings up the card, which still needs a click', () => {
    expect(check('Yes, please accept the emergency savings step.').intents).toEqual([
      { type: 'draft_accept', stepId },
    ]);
  });
});

describe('model prose never says something was accepted, recorded or moved', () => {
  it('flags claims and keeps sentences about what happens after a click', () => {
    for (const s of [
      'All steps are accepted.',
      'Done.',
      "I've recorded your contribution.",
      'Your contribution has been recorded.',
      'The money was transferred to your emergency fund.',
    ])
      expect(claimsAction(s), s).toBe(true);
    for (const s of [
      'Nothing is recorded until you click Report.',
      'Once you accept, the step is added to your plan.',
      'The income you reported is in your profile.',
      'Your investments are invested for the long term.',
      'The step is not accepted yet.',
    ])
      expect(claimsAction(s), s).toBe(false);
  });

  it('boundProse removes the claim and says why', () => {
    const adjustments = new Set<ProseAdjustment>();
    const out = boundProse(
      'Done. All steps are accepted and your contribution is recorded. Your plan shows each step.',
      [],
      adjustments,
    );
    expect(out).toBe('Your plan shows each step.');
    expect(adjustments.has('action_claim')).toBe(true);
  });
});
