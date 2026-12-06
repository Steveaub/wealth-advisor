import type { FactField, Period } from '@/lib/profile/facts';
import { HOME_TARGET_QUESTION, questions } from '@/lib/intake/questions';
import { answerTopic } from '@/lib/intake/response-selection';
import type { AdvisorTurn, ProposedFact, ProposedGoal } from './contracts';

/**
 * The deterministic scripted advisor for the golden fictional walkthrough (spec §10). It answers
 * the scripted messages, an opening home goal in the person's own words and two generic correction
 * patterns; everything else falls through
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
  /** The goal's kind; home unless stated. */
  goalKind?: 'home' | 'retirement';
  intents?: AdvisorTurn['intents'];
  /**
   * The one question that ends the reply (PR #65). With the person's records it is the next
   * missing figure (see `scriptedTurn`); this text is used without them.
   */
  ask?: string;
}

/** Chooses the one question for a reply from the person's records; null asks nothing. */
export type NextQuestion = (pending: readonly FactField[]) => string | null;

export const HOME_GOAL_ID = 'goal:home';
export const RETIREMENT_GOAL_ID = 'goal:retirement';

/** Walkthrough messages in order; the UI can offer them as suggestions in scripted mode. */
export const GOLDEN_SCRIPT: readonly Step[] = [
  {
    id: 'goal',
    message: "We'd love to buy a home in about three years. We've saved $15k toward it.",
    reply:
      "A home in about three years, with $15k already saved toward it. I've noted that for you to review. To see how it fits, I'll ask about your money one figure at a time.",
    ask: questions.monthlyIncomeCents,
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
      'Thanks. $8,500 coming in, and necessities, other bills, meals out and travel are ready for you to review.',
    ask: questions.emergencySavingsCents,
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
    reply: 'Got it. Once you confirm these, Today, Safety and Freedom fill in.',
    ask: HOME_TARGET_QUESTION,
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

/**
 * Guided emergency-savings walkthrough (E1): goal → numbers → options → a plan. Reports of
 * progress happen on the plan's step, as in the home walkthrough. The amounts are the same
 * fictional household, so every journey reads the same Today and Safety.
 */
export const EMERGENCY_SCRIPT: readonly Step[] = [
  {
    id: 'goal',
    message: 'We want to build up our emergency savings.',
    reply:
      'Good call: emergency savings carry you through a hard month without new debt. To size them: what comes in each month after tax, what goes out on necessities, other bills, meals out and travel, how much is in emergency savings now, and how much do you plan to save each month?',
    intents: [{ type: 'ask', field: 'takeHomeIncome' }],
  },
  {
    id: 'numbers',
    message:
      'We take home $8,500 a month. Necessities are $4,000, other bills are $500, meals out and fun are $1,000 and travel is $700. We have $12,000 in emergency savings and plan to save $1,500 a month.',
    reply:
      'Thanks. Once you confirm these, Safety shows how many months your emergency savings cover and the target to aim for. Then ask me for your options.',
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
        field: 'diningEntertainmentSpending',
        value: 100_000,
        period: 'monthly',
        evidence: 'meals out and fun are $1,000',
      },
      {
        field: 'discretionaryTravelSpending',
        value: 70_000,
        period: 'monthly',
        evidence: 'travel is $700',
      },
      { field: 'emergencySavings', value: 1_200_000, evidence: '$12,000 in emergency savings' },
      {
        field: 'savingsContribution',
        value: 150_000,
        period: 'monthly',
        evidence: 'plan to save $1,500 a month',
      },
    ],
    intents: [{ type: 'show', view: 'safety' }],
  },
  {
    id: 'options',
    message: 'What are our options?',
    reply:
      'Here is my recommendation and the alternatives, with what each leaves for other goals. Nothing is set aside until you accept a plan step.',
    intents: [{ type: 'compare', scenarioIds: ['planned', 'all'] }],
  },
  {
    id: 'choose',
    message: "Let's go with the recommended amount.",
    reply:
      'Here is the plan. Nothing starts until you accept the step, and you can report each contribution as you go.',
    intents: [{ type: 'propose_actions', scenarioId: 'planned' }],
  },
];

/**
 * Guided retirement walkthrough (R1): goal → numbers → options → a plan. Freedom figures come
 * from calculateFreedom at the illustrative withdrawal rate; nothing here predicts growth or a
 * retirement date. The household's numbers match the other walkthroughs.
 */
export const RETIREMENT_SCRIPT: readonly Step[] = [
  {
    id: 'goal',
    message: 'We want to plan for retirement in about 20 years.',
    reply:
      "Retirement in about 20 years: I've noted it for you to review. I won't predict a date or market returns; I'll show how much of each year your investments could cover today, at an illustrative 4% withdrawal rate. To start: how much is invested, what yearly lifestyle do you want in retirement, what comes in and goes out each month, how much is in emergency savings, and how much do you plan to save each month?",
    goal: { targetInMonths: 240, evidence: 'plan for retirement in about 20 years' },
    goalKind: 'retirement',
    intents: [{ type: 'ask', field: 'eligibleInvestments' }],
  },
  {
    id: 'numbers',
    message:
      'We have $90,000 invested and want a $100,000 a year lifestyle in retirement. We take home $8,500 a month. Necessities are $4,000, other bills are $500, meals out and fun are $1,000 and travel is $700. We have $12,000 in emergency savings and plan to save $1,500 a month.',
    reply:
      'Thanks. Once you confirm these, Freedom shows your Lifestyle coverage: how much of each year your investments could pay for, without working. Then ask me how you could improve it.',
    facts: [
      { field: 'eligibleInvestments', value: 9_000_000, evidence: '$90,000 invested' },
      {
        field: 'desiredLifestyleSpending',
        value: 10_000_000,
        period: 'annual',
        evidence: '$100,000 a year lifestyle in retirement',
      },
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
        field: 'diningEntertainmentSpending',
        value: 100_000,
        period: 'monthly',
        evidence: 'meals out and fun are $1,000',
      },
      {
        field: 'discretionaryTravelSpending',
        value: 70_000,
        period: 'monthly',
        evidence: 'travel is $700',
      },
      { field: 'emergencySavings', value: 1_200_000, evidence: '$12,000 in emergency savings' },
      {
        field: 'savingsContribution',
        value: 150_000,
        period: 'monthly',
        evidence: 'plan to save $1,500 a month',
      },
    ],
    intents: [{ type: 'show', view: 'freedom' }],
  },
  {
    id: 'options',
    message: 'How could we improve our coverage?',
    reply:
      'Here is what each monthly amount would add, as a plain sum before any growth, and what it leaves for other goals. Nothing is invested until you accept a plan step.',
    intents: [{ type: 'compare', scenarioIds: ['invest-planned', 'invest-all'] }],
  },
  {
    id: 'choose',
    message: "Let's invest our planned savings.",
    reply:
      'Here is the plan. Nothing starts until you accept the step, and you can report each contribution as you go.',
    intents: [{ type: 'propose_actions', scenarioId: 'invest-planned' }],
  },
];

export type Journey = 'home' | 'emergency' | 'retirement';

/** Every scripted walkthrough, keyed by the goal the person chose. */
export const JOURNEY_SCRIPTS: Record<Journey, readonly Step[]> = {
  home: GOLDEN_SCRIPT,
  emergency: EMERGENCY_SCRIPT,
  retirement: RETIREMENT_SCRIPT,
};

const EMERGENCY_WISH = /\bemergency (savings|fund|cash|reserve)\b/i;
const RETIREMENT_WISH = /\bretire(ment)?\b/i;

/**
 * Which walkthrough the conversation is on, so suggestions stay relevant: a home goal means
 * home; an emergency-savings opening (with no goal) means emergency; otherwise home, as before.
 */
export function journeyFor(userMessages: readonly string[], goalKinds: readonly string[]): Journey {
  if (goalKinds.includes('home')) return 'home';
  if (goalKinds.includes('retirement')) return 'retirement';
  if (userMessages.some((m) => EMERGENCY_WISH.test(m))) return 'emergency';
  if (userMessages.some((m) => RETIREMENT_WISH.test(m))) return 'retirement';
  return 'home';
}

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
  goalKind: 'home' | 'retirement' = 'home',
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
    ? [
        goalKind === 'retirement'
          ? { id: RETIREMENT_GOAL_ID, kind: 'retirement', name: 'Retirement', ...goal, turnId }
          : { id: HOME_GOAL_ID, kind: 'home', name: 'Home', ...goal, turnId },
      ]
    : [];
  return { mode: 'scripted', reply, facts: proposed, goals, intents, notice: SCRIPTED_NOTICE };
}

const NUMBER_WORDS: Record<string, number> = {
  a: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};
const HOME_WISH =
  /\b(?:buy(?:ing)?|purchas(?:e|ing)|own(?:ing)?|get(?:ting)?)\b[^.?!$]{0,15}?\b(?:a|an|our|my|the)\s+(?:first\s+|own\s+|new\s+|bigger\s+|family\s+)?(?:home|house|condo|place)\b/i;
const NOT_A_WISH = /\b(?:don'?t|do not|not|never|no longer|won'?t)\b[^.?!]{0,20}$/i;
/** Only directly after the purchase clause ("buy a home in about three years"). */
const WHEN =
  /^(\s*,?\s*)((?:in|within)\s+(?:about\s+|around\s+|roughly\s+|maybe\s+|the next\s+)?(\d{1,2}|a|one|two|three|four|five|six|seven|eight|nine|ten)\s+(years?|months?))\b/i;
/** Only an affirmative statement: "we've saved", "I have already saved". */
const SAVED =
  /\b(?:we|i)(?:'ve|\s+have)?\s+(?:already\s+)?saved\s+(?:about\s+|around\s+)?\$(\d[\d,]*(?:\.\d{1,2})?)(\s?k)?\s+(?:toward|towards|for)\s+(?:it|the home|the house|a home|a house)\b/i;
/**
 * A home-savings clause SAVED did not affirm (negated or hedged): ask instead. Savings for
 * anything else ("saved $15k for retirement") is not this, and falls through to extraction.
 */
const SAVED_MENTION =
  /\bsaved\s+(?:about\s+|around\s+)?\$\d[\d,]*(?:\.\d{1,2})?(?:\s?k)?\s+(?:toward|towards|for)\s+(?:it|the home|the house|a home|a house)\b/i;
const UNSURE =
  /\b(?:not|never|no|haven't|hasn't|hadn't|didn't|if|hope|hoping|plan|planning|want|wish|would|could|might|maybe|need|will|going to)\b/i;

/**
 * An opening home-purchase goal in the person's own words ("We want to buy a house in 3 years").
 * Proposes only what was clearly said: a timeframe attached to the purchase clause and an
 * affirmative saved amount; anything ambiguous is asked about instead. Any other dollar figure
 * in the message is left to structured extraction (returns null).
 */
function openingHomeGoal(message: string, turnId: string, next?: NextQuestion): AdvisorTurn | null {
  // Same-length apostrophe normalization: indices still point into the original for evidence.
  const text = message.replace(/[‘’]/g, "'");
  const wish = HOME_WISH.exec(text);
  if (!wish || NOT_A_WISH.test(text.slice(0, wish.index))) return null;
  const wishEnd = wish.index + wish[0].length;
  const when = WHEN.exec(text.slice(wishEnd));
  const affirmed = SAVED.exec(text);
  // The words before "we've saved" in its own sentence must not negate or hedge it.
  const sentenceStart = affirmed
    ? Math.max(...['.', '?', '!'].map((p) => text.lastIndexOf(p, affirmed.index))) + 1
    : 0;
  const saved =
    affirmed && !UNSURE.test(text.slice(sentenceStart, affirmed.index)) ? affirmed : null;
  const mentioned = !saved && SAVED_MENTION.test(text);
  const dollars = text.match(/\$\s?\d/g)?.length ?? 0;
  if (dollars > (saved || mentioned ? 1 : 0)) return null;
  const spans: [number, number][] = [[wish.index, wishEnd]];
  if (when) spans.push([wishEnd + when[1].length, wishEnd + when[0].length]);
  if (saved) spans.push([saved.index, saved.index + saved[0].length]);
  const start = Math.min(...spans.map((s) => s[0]));
  const end = Math.max(...spans.map((s) => s[1]));
  if (end - start > 280) return null;
  const n = when ? (NUMBER_WORDS[when[3].toLowerCase()] ?? Number(when[3])) : 0;
  const months = when ? (when[4].toLowerCase().startsWith('year') ? n * 12 : n) : 0;
  const savedText = saved ? `$${saved[1]}${saved[2] ? 'k' : ''}` : null;
  const savedCents = saved ? amount(saved[1]) * (saved[2] ? 1000 : 1) : null;
  const goal: GoalSpec = {
    ...(months >= 1 && months <= 600 ? { targetInMonths: months } : {}),
    ...(savedCents !== null ? { savedCents } : {}),
    evidence: message.slice(start, end),
  };
  // One question (PR #65): the timing when it is missing; then home savings that were mentioned
  // but not affirmed (asked, never assumed); else the next missing money figure.
  const money = when && !mentioned;
  const ask = !when
    ? 'When would you like to buy?'
    : mentioned
      ? "If you've already saved toward it, tell me how much."
      : next
        ? next([])
        : questions.monthlyIncomeCents;
  const reply = [
    `A home${when ? ` ${when[2]}` : ''}${savedText ? `, with ${savedText} already saved toward it` : ''}. I've noted that for you to review.`,
    ...(money ? ["To see how it fits, I'll ask about your money one figure at a time."] : []),
    ...(ask ? [ask] : []),
  ].join(' ');
  return turn(turnId, reply, [], goal, [{ type: 'ask', field: 'takeHomeIncome' }]);
}

/**
 * The scripted reply for `message`, or null when the script does not cover it. `next` picks the
 * one question from the person's records, so a figure already confirmed or waiting for review is
 * never asked for again; without it each reply ends with its own fixed question.
 */
export function scriptedTurn(
  message: string,
  turnId: string,
  next?: NextQuestion,
): AdvisorTurn | null {
  const said = normalize(message);
  const step = [...GOLDEN_SCRIPT, ...EMERGENCY_SCRIPT, ...RETIREMENT_SCRIPT].find(
    (s) => normalize(s.message) === said,
  );
  if (step) {
    // Evidence must be an exact quote of what was sent, including quote style.
    const evidence = (e: string) => (message.includes(e) ? e : null);
    const facts = step.facts?.filter((f) => evidence(f.evidence));
    if (facts?.length !== step.facts?.length || (step.goal && !evidence(step.goal.evidence)))
      return null;
    const ask = step.ask && (next ? next(step.facts?.map((f) => f.field) ?? []) : step.ask);
    const reply = ask ? `${step.reply} ${ask}` : step.reply;
    return turn(turnId, reply, step.facts, step.goal, step.intents, step.goalKind);
  }
  // A question about the home ("When can we buy the house?") is answered from the engine view,
  // never taken as a new home goal.
  const opening = answerTopic(message) ? null : openingHomeGoal(message, turnId, next);
  if (opening) return opening;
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
