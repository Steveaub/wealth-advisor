import type { FactField, Period } from '@/lib/profile/facts';
import type { AdvisorTurn, ProposedFact, ProposedGoal } from './contracts';

/**
 * The deterministic scripted advisor for the golden fictional walkthrough (spec §10). It answers
 * only the scripted messages (and two generic correction patterns); everything else falls through
 * to the local fallback. Replies restate only the person's own figures and never compute; the
 * engine renders every result.
 */
export const SCRIPTED_NOTICE =
  'Scripted demo advisor: pre-written replies for this fictional demo. No AI model was used.';

type FactSpec = { field: FactField; value: number | string; period?: Period; evidence: string };
type GoalSpec = Omit<ProposedGoal, 'id' | 'turnId' | 'kind' | 'name'>;
interface Step {
  id: string;
  message: string;
  reply: string;
  facts?: FactSpec[];
  goal?: GoalSpec;
  intents?: AdvisorTurn['intents'];
}

export const HOME_GOAL_ID = 'goal:home';

/** Walkthrough messages in order; the UI can offer them as suggestions in scripted mode. */
export const GOLDEN_SCRIPT: readonly Step[] = [
  {
    id: 'goal',
    message: "We'd love to buy a home in about three years. We've saved $15k toward it.",
    reply:
      "A home in about three years, with $15k already saved toward it. I've noted that for you to review. To see how it fits: what comes in each month after tax, and what goes out on necessities, other bills, meals out and travel?",
    goal: {
      targetInMonths: 36,
      savedCents: 1_500_000,
      evidence: "buy a home in about three years. We've saved $15k toward it",
    },
    intents: [{ type: 'ask', field: 'takeHomeIncome' }],
  },
  {
    id: 'cashflow',
    message:
      'We take home $8,500 a month. Necessities are $4,000 including $2,200 rent, other bills are $500 for the car payment, and we spend $1,000 on meals out and fun and $700 on travel.',
    reply:
      'Thanks. $8,500 coming in, and necessities, other bills, meals out and travel are ready for you to review. Next: how much emergency cash and investments do you have, what would a year without work cost, and how much can you set aside each month?',
    facts: [
      {
        field: 'takeHomeIncome',
        value: 850_000,
        period: 'monthly',
        evidence: 'take home $8,500 a month',
      },
      {
        field: 'essentialSpending',
        value: 400_000,
        period: 'monthly',
        evidence: 'Necessities are $4,000',
      },
      {
        field: 'committedSpending',
        value: 50_000,
        period: 'monthly',
        evidence: 'other bills are $500',
      },
      {
        field: 'debtPayment',
        value: 50_000,
        period: 'monthly',
        evidence: '$500 for the car payment',
      },
      {
        // The payment is what the $500 of other bills is for, so it is already counted there.
        field: 'debtPaymentTreatment',
        value: 'included',
        evidence: 'other bills are $500 for the car payment',
      },
      {
        field: 'diningEntertainmentSpending',
        value: 100_000,
        period: 'monthly',
        evidence: '$1,000 on meals out and fun',
      },
      {
        field: 'discretionaryTravelSpending',
        value: 70_000,
        period: 'monthly',
        evidence: '$700 on travel',
      },
    ],
    goal: { currentHousingCents: 220_000, evidence: 'including $2,200 rent' },
    intents: [{ type: 'show', view: 'today' }],
  },
  {
    id: 'balances',
    message:
      'We have $12,000 in emergency savings and $90,000 invested. A year without work would cost $100,000. We owe $18,000 on the car, and that payment is already in the $500. We can set aside $1,500 a month.',
    reply:
      'Got it. Once you confirm these, Today, Safety and Freedom fill in. For the home: how much will the down payment and closing take, and what would owning cost each month?',
    facts: [
      { field: 'emergencySavings', value: 1_200_000, evidence: '$12,000 in emergency savings' },
      { field: 'eligibleInvestments', value: 9_000_000, evidence: '$90,000 invested' },
      {
        field: 'desiredLifestyleSpending',
        value: 10_000_000,
        period: 'annual',
        evidence: 'A year without work would cost $100,000',
      },
      { field: 'debtBalance', value: 1_800_000, evidence: 'We owe $18,000 on the car' },
      {
        field: 'savingsContribution',
        value: 150_000,
        period: 'monthly',
        evidence: 'set aside $1,500 a month',
      },
    ],
    intents: [{ type: 'show', view: 'safety' }],
  },
  {
    id: 'home',
    message:
      'The home needs $60,000 for the down payment and closing, and owning would cost $3,100 a month.',
    reply:
      'Noted. The plan view shows when the home cash would be ready on your current path and how that compares with your three-year target. One open question: what interest rate is the car loan?',
    goal: {
      targetCents: 6_000_000,
      ownerHousingCents: 310_000,
      evidence:
        'needs $60,000 for the down payment and closing, and owning would cost $3,100 a month',
    },
    intents: [
      { type: 'show', view: 'goals' },
      { type: 'ask', field: 'debtInterestRate' },
    ],
  },
  {
    id: 'compare',
    message: 'What could we change?',
    reply:
      'Here are four paths side by side: what each changes, when the home cash would be ready, and how safe you would be after the move. Pick one to turn into a plan.',
    intents: [{ type: 'compare', scenarioIds: ['A', 'B', 'C', 'D'] }],
  },
  {
    id: 'choose',
    message: "Let's go with C.",
    reply:
      'Here is a plan for C. Nothing starts until you accept each step, and you can report progress as you go.',
    intents: [{ type: 'propose_actions', scenarioId: 'C' }],
  },
];

const normalize = (s: string) =>
  s
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!?]+$/, '')
    .toLowerCase();
const amount = (s: string) => Math.round(Number(s.replace(/,/g, '')) * 100);

function turn(
  turnId: string,
  reply: string,
  facts: FactSpec[] = [],
  goal?: GoalSpec,
  intents: AdvisorTurn['intents'] = [],
): AdvisorTurn {
  const proposed: ProposedFact[] = facts.map((f) => ({
    id: `${turnId}:${f.field}`,
    field: f.field,
    value: f.value,
    ...(f.period ? { period: f.period } : {}),
    estimated: false,
    evidence: f.evidence,
    turnId,
  }));
  const goals: ProposedGoal[] = goal
    ? [{ id: HOME_GOAL_ID, kind: 'home', name: 'Home', ...goal, turnId }]
    : [];
  return { mode: 'scripted', reply, facts: proposed, goals, intents, notice: SCRIPTED_NOTICE };
}

/** The scripted reply for `message`, or null when the script does not cover it. */
export function scriptedTurn(message: string, turnId: string): AdvisorTurn | null {
  const said = normalize(message);
  const step = GOLDEN_SCRIPT.find((s) => normalize(s.message) === said);
  if (step) {
    // Evidence must be an exact quote of what was sent, including quote style.
    const evidence = (e: string) => (message.includes(e) ? e : null);
    const facts = step.facts?.filter((f) => evidence(f.evidence));
    if (facts?.length !== step.facts?.length || (step.goal && !evidence(step.goal.evidence)))
      return null;
    return turn(turnId, step.reply, step.facts, step.goal, step.intents);
  }
  const correction = message.match(/^\s*actually,? (necessities are \$(\d[\d,]*(?:\.\d{1,2})?))/i);
  if (correction)
    return turn(
      turnId,
      `Thanks. I've proposed $${correction[2]} for necessities. Your confirmed amount stays in use until you confirm the change.`,
      [
        {
          field: 'essentialSpending',
          value: amount(correction[2]),
          period: 'monthly',
          evidence: correction[1],
        },
      ],
    );
  const rate = message.match(/(the car loan is (\d{1,2}(?:\.\d{1,2})?)%)/i);
  if (rate)
    return turn(turnId, `Thanks. ${rate[2]}% is noted for you to review.`, [
      { field: 'debtInterestRate', value: Number(rate[2]), evidence: rate[1] },
    ]);
  return null;
}
