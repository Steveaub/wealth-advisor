import { fieldLabel } from '@/components/advisor/labels';
import { money } from '@/components/format';
import type { AdvisorContext } from '@/lib/advisor/engine-context';
import { formatFact, labels, type Fact, type Field, type IntakeRequest } from './contracts';
import { intakeSummary } from './finance';
import { reviewQuestions, UPCOMING_COSTS_QUESTION } from './questions';

// Topic preferences affect conversation only, never the confirmed financial profile.
export function currentFinancesRequested(input: IntakeRequest): boolean {
  // Local fallback recognizes only this turn. Gemini supplies a structured per-turn intent.
  return /current financial (?:situation|picture)|managing (?:our|my) money|how (?:are we|am I) doing financially|before (?:we |you )?(?:talk about|discuss).*retirement/i.test(
    input.message,
  );
}

export function currentFinancesReply(input: IntakeRequest): string {
  const summary = intakeSummary(input.state);
  const parts = [
    'Let’s look at today first; retirement can wait. This is a preliminary look, not a full recommendation. Notes you haven’t confirmed are used only in figures marked preliminary; confirmed estimates are still estimates.',
  ];
  if (summary.runway !== null)
    parts.push(
      `Your confirmed emergency cash covers about ${summary.runway.toFixed(1)} months of necessities, other must-pay bills and half of meals out and fun. Optional travel is excluded. Investments are separate, not backup cash.`,
    );
  else
    parts.push(
      'I cannot yet judge your cash cushion without confirmed emergency cash and a breakdown of necessities, other must-pay bills, and meals out and fun. Investments do not replace readily available cash.',
    );
  // Only the deterministic cashflow status may support a spending-versus-income statement.
  const { cashflow } = summary;
  if (cashflow.status === 'within')
    parts.push(
      'Reported spending does not exceed take-home income, but that alone does not show money is free to spend: savings commitments and upcoming costs still matter.',
    );
  else if (cashflow.status === 'exceeds')
    parts.push(
      'Reported spending exceeds take-home income. That is a concern to check before deciding how much to save or invest.',
    );
  else if (cashflow.missing.includes('debtPaymentTreatment'))
    parts.push(
      'I cannot yet judge whether spending fits your income: I need to know whether your debt payment is already included in your other bills, because counting it separately could change the answer.',
    );
  else
    parts.push(
      'I cannot yet judge whether spending fits your income: I need confirmed take-home income and a complete spending breakdown, without counting bills twice.',
    );
  const missing = [
    ...(!hasAnswer(input, 'debtRatePercent') ? ['credit card interest rates'] : []),
    'minimum payments and repayment obligations',
    'cash needed soon',
    ...(!hasAnswer(input, 'monthlySavingsCents') ? ['existing savings commitments'] : []),
  ];
  parts.push(
    `Credit card debt may be costly; the balance alone does not tell us how urgent it is. Before suggesting changes, I need to clarify ${missing.join(', ')}.`,
  );
  const question = reviewQuestion(input);
  return [...parts, question].join(' ');
}

/** Review-relevant next question: debt cost, required payments, savings, upcoming cash. */
export function reviewQuestion(input: IntakeRequest): string {
  const missing = (
    ['debtRatePercent', 'monthlyCommittedCents', 'monthlySavingsCents'] as const
  ).find((f) => !hasAnswer(input, f));
  return missing ? reviewQuestions[missing] : UPCOMING_COSTS_QUESTION;
}

// Conversation may acknowledge proposals. Calculators still receive confirmed() only.
export function hasAnswer(input: IntakeRequest, field: Field): boolean {
  return input.state.facts.some(
    (f) => f.field === field && ['confirmed', 'proposed', 'estimated'].includes(f.status),
  );
}
/**
 * The app's own line for this turn's notes. With `restateAll`, every note is restated with its
 * label and value, written by the app from the validated note: the only restatement of the
 * person's balances an AI reply carries (OpenAI beta; Codex PR #67 finding 1).
 */
export function pendingAcknowledgement(facts: Fact[], restateAll = false): string {
  const pending = facts.filter((f) => ['proposed', 'estimated'].includes(f.status));
  if (!pending.length) return '';
  const details = pending.filter(
    (f) =>
      restateAll ||
      ['debtRatePercent', 'monthlyDebtPaymentCents', 'debtPaymentTreatment'].includes(f.field),
  );
  return `New notes awaiting your confirmation${details.length ? ': ' + details.map((f) => `${labels[f.field]}: ${formatFact(f)}`).join('; ') : ''}. Until you confirm them, they’re used only in figures marked preliminary. `;
}
export function debtGoalTradeoff(): string {
  return 'If the reported card terms make this costly debt, reducing it is a strong priority to compare with saving for the house: it can reduce interest costs. Keep essential bills, required payments and emergency cash protected. Saving everything for the down payment could prolong expensive debt; paying debt faster could delay the purchase or mean a smaller down payment. This is a preliminary trade-off, not a payoff schedule or a final allocation. What down payment would you like to have by your house-purchase date?';
}

/** The one deterministic figure worth repeating in a current-finances answer. */
export function runwayLine(input: IntakeRequest): string {
  const { runway } = intakeSummary(input.state);
  return runway === null
    ? ''
    : `From the notes you confirmed, emergency cash covers about ${runway.toFixed(1)} months of necessities, other must-pay bills and half of meals out and fun.`;
}

// ---------------------------------------------------------------------------
// Answer lines (docs/specs/POST_LIVE_TEST_IMPROVEMENTS.md, P2a): a small, fixed set of questions
// answered with fixed templates filled only from the engine view. The model never computes;
// these lines restate what the Plan, Safety, Freedom and Today views already show.
// ---------------------------------------------------------------------------

/** The questions the app answers with its own figures. */
export type AnswerTopic =
  'home_compare' | 'home_timeline' | 'reserve_timeline' | 'coverage' | 'investments' | 'capacity';

/** Room kept free in a model reply for the answer line, which is never trimmed. */
export const ANSWER_ROOM = 600;

const QUESTION_START =
  /^\s*(?:how|when|what|which|will|would|can|could|do|does|is|are|should|if)\b/i;
const RESERVE_WORDS =
  /\b(?:emergency(?: fund| savings| cash| reserve)?|reserve|rainy[- ]day|cushion|safety net)\b/i;
const HOME_WORDS = /\b(?:homes?|house|down ?payment)\b/i;
const LETTERED = /\b(?:options?|paths?|scenarios?|plans?)\s+([A-D])\b/g;

const INVESTMENT_WORDS = /\b(?:investments?|invested|portfolio|nest egg|retirement savings)\b/i;

/** Each test reads one question sentence `q`; `message` is the whole message, for its subject. */
const TOPICS: readonly (readonly [AnswerTopic, (q: string, message: string) => boolean])[] = [
  [
    'home_compare',
    (q) =>
      /\b(?:options?|paths?|scenarios?|plans?)\s+[A-D]\b[^?]*\b(?:or|and|vs\.?|versus|against)\s+(?:(?:options?|paths?|scenarios?|plans?)\s+)?[A-D]\b/.test(
        q,
      ) ||
      (HOME_WORDS.test(q) &&
        /\b(?:trade-?offs?|difference|compare|comparison|versus|vs\.?)\b|\b(?:first|before)\b[^?]*\bor\b/i.test(
          q,
        )),
  ],
  [
    'reserve_timeline',
    (q) =>
      RESERVE_WORDS.test(q) &&
      /\b(?:how long|how many months|when|how soon|what month)\b/i.test(q) &&
      /\b(?:full|fill(?:ed)?|reach(?:ed)?|hit|get (?:to|there)|target|funded|topped up|complete)\b/i.test(
        q,
      ),
  ],
  [
    'home_timeline',
    (q) =>
      HOME_WORDS.test(q) &&
      /\b(?:when|how (?:soon|long|late|early)|what month|which month)\b/i.test(q),
  ],
  [
    'coverage',
    (q, message) => {
      const cash = (s: string) => RESERVE_WORDS.test(s) || /\b(?:cash|savings)\b/i.test(s);
      // "Our emergency savings are now $15,000. How many months does that cover?"
      const about = cash(q) || (!INVESTMENT_WORDS.test(q) && cash(message));
      return (
        about &&
        (/\b(?:how (?:many months|long)|months?)\b[^?]*\b(?:cover|last|carry|get (?:us|me) through)\b/i.test(
          q,
        ) ||
          /\brunway\b/i.test(q))
      );
    },
  ],
  [
    'investments',
    (q) =>
      /\blifestyle coverage\b/i.test(q) ||
      (INVESTMENT_WORDS.test(q) && /\b(?:cover|fund|support|enough|pay for|last)\b/i.test(q)),
  ],
  [
    'capacity',
    (q) =>
      /\bhow much\b[^?]*\b(?:can|could|are (?:we|you) able to|afford to)\b[^?]*\b(?:save|set aside|put (?:away|aside))\b/i.test(
        q,
      ) || /\b(?:available|left(?: over)?) to save\b/i.test(q),
  ],
];

/** The sentences of a message that ask something. */
function questionSentences(message: string): string[] {
  return message
    .split(/(?<=[.!?])\s+/)
    .filter((s) => s.trim().endsWith('?') || QUESTION_START.test(s));
}

/**
 * Which supported question the person asked, from their own words (never the model's). Only
 * question sentences count, so "we can save $1,000 a month" is a statement, not a question.
 */
export function answerTopic(message: string): AnswerTopic | null {
  const asked = questionSentences(message);
  for (const [topic, test] of TOPICS) if (asked.some((q) => test(q, message))) return topic;
  return null;
}

/**
 * The one monthly amount a timeline or coverage question names ("…full at $700 a month?"), as
 * written, or null. Only question sentences count; a stated plan ("We save $700 a month.")
 * stays a note for the person to confirm.
 */
export function askedMonthlyAmount(message: string): string | null {
  const topic = answerTopic(message);
  if (topic !== 'reserve_timeline' && topic !== 'investments') return null;
  const found = questionSentences(message).flatMap((s) => [
    ...s.matchAll(/(\$\s?\d[\d,]*(?:\.\d{1,2})?(?:\s?k\b)?)\s*(?:a|per|each|every)\s+month\b/gi),
  ]);
  return found.length === 1 ? found[0][1] : null;
}

/** Dollar amounts written in the question sentences, in cents. */
function askedAmounts(message: string): number[] {
  return questionSentences(message).flatMap((s) =>
    [...s.matchAll(/\$\s?(\d[\d,]*(?:\.\d{1,2})?)(\s?k\b)?/gi)].map((m) =>
      Math.round(Number(m[1].replace(/,/g, '')) * (m[2] ? 1000 : 1) * 100),
    ),
  );
}

type Basis = 'confirmed' | 'preliminary' | null;
const months = (n: number) => `${n} ${n === 1 ? 'month' : 'months'}`;
const list = (items: readonly string[]) => {
  const u = [...new Set(items)];
  return u.length < 2 ? (u[0] ?? '') : `${u.slice(0, -1).join(', ')} and ${u.at(-1)}`;
};
export const CONFIRMED_BASIS = 'This uses only numbers you’ve confirmed.';
export const PRELIMINARY_BASIS = 'This is preliminary: it uses notes you haven’t confirmed yet.';
/** Every answer line that gives a figure ends by saying what it rests on. */
function basisLine(bases: readonly Basis[]): string {
  return bases.includes('preliminary') ? PRELIMINARY_BASIS : CONFIRMED_BASIS;
}
/** What is missing, in the same words as the views' "Needs: …" lines. */
function cannot(what: string, missing: readonly string[]): string {
  return missing.length
    ? `I can’t ${what} yet. It still needs ${list(missing.map(fieldLabel))}.`
    : `I can’t ${what} yet: some of the numbers it needs aren’t complete.`;
}
const join = (...parts: string[]) => parts.filter(Boolean).join(' ');

type HomeOption = Extract<
  NonNullable<AdvisorContext['options']>,
  { kind: 'home' }
>['options'][number];
/** "option A (current path: reserve, then home)"; labels with figures in them are left out. */
const optionName = (o: HomeOption) =>
  /\d/.test(o.label) ? `option ${o.id}` : `option ${o.id} (${o.label.toLowerCase()})`;
const vsTarget = (n: number | null) =>
  n === null
    ? ''
    : n > 0
      ? `, ${months(n)} after your target month`
      : n < 0
        ? `, ${months(-n)} before your target month`
        : ', right on your target month';

function reserveTimeline(message: string, c: AdvisorContext): string {
  const s = c.safety;
  const what = 'give a timeline for your emergency savings';
  if (s.status === 'needs') return cannot(what, s.missing);
  const target = money(s.reserveTargetCents);
  if (s.stillNeededCents === 0)
    return join(
      `Your emergency savings of ${money(s.emergencySavingsCents)} already meet the ${target} target.`,
      basisLine([s.basis]),
    );
  const o = c.options;
  if (o?.kind === 'home') {
    const rows = o.options.filter((x) => x.status === 'ready').slice(0, 3);
    if (!rows.length) return cannot(what, []);
    const said = rows.map((x) =>
      x.reserveFullMonth === null
        ? `with ${optionName(x)}, nothing is added to the reserve`
        : `with ${optionName(x)}, the reserve is full in month ${x.reserveFullMonth}`,
    );
    const text = said.join('; ');
    return join(
      `${text[0].toUpperCase()}${text.slice(1)}.`,
      basisLine([s.basis, ...rows.map((x) => x.basis)]),
    );
  }
  if (o?.kind !== 'emergency') {
    if (c.today.status === 'blocked') return cannot(what, c.today.missing);
    return 'I don’t have an emergency-savings timeline to show right now. The Plan view shows the options that apply.';
  }
  const asked = askedAmounts(message);
  const chosen =
    o.options.find((x) => x.id === c.plan?.chosenOptionId) ??
    o.options.find((x) => x.id === o.recommendedId);
  const rows = asked.length
    ? o.options.filter((x) => asked.includes(x.monthlyCents))
    : chosen
      ? [chosen]
      : o.options.slice(0, 3);
  if (asked.length && !rows.length)
    return 'I can time only a monthly amount. Tell me how much a month, for example “what if we saved … a month?”, and I’ll add it to your options.';
  if (!rows.length) return cannot(what, []);
  const said = rows.map((x) => {
    const m = money(x.monthlyCents);
    if (x.status === 'invalid')
      return c.today.availableToSaveCents === null
        ? `${m} a month is more than you have available to save each month.`
        : `${m} a month is more than the ${money(c.today.availableToSaveCents)} you have available to save each month.`;
    if (x.targetReachedInMonths === null)
      return `At ${m} a month, you wouldn’t reach the ${target} target.`;
    return `At ${m} a month, you’d reach your ${target} emergency savings target in about ${months(x.targetReachedInMonths)}.`;
  });
  const timed = rows.some((x) => x.status === 'ready' && x.targetReachedInMonths);
  return join(
    ...said,
    timed
      ? 'This assumes you set that amount aside every month, with no interest and nothing withdrawn along the way.'
      : '',
    basisLine([s.basis, c.today.basis, ...rows.map((x) => x.basis)]),
  );
}

/** Why there is no home comparison yet, from the person's own goal records. */
function homeMissing(c: AdvisorContext): string {
  const what = 'time the home purchase';
  const g = c.goals.find((x) => x.kind === 'home');
  if (!g) return `I can’t ${what} yet: there’s no home goal noted.`;
  if (g.status !== 'confirmed')
    return `I can’t ${what} yet: your home goal needs to be confirmed first.`;
  const missing = [
    ...(g.targetCents === null ? ['the home target'] : []),
    ...(g.savedCents === null ? ['how much is already saved for it'] : []),
  ];
  if (missing.length) return `I can’t ${what} yet. It still needs ${list(missing)}.`;
  if (c.safety.status === 'needs') return cannot(what, c.safety.missing);
  if (c.today.status === 'blocked') return cannot(what, c.today.missing);
  return `I can’t ${what} yet. It still needs your housing costs now and after buying, in Edit goal details.`;
}

/**
 * The one option letter a question names ("…on option B?"), or null. A–H, so a letter that is
 * not a current option is reported rather than ignored; "I" is never read as a letter.
 */
function namedOption(message: string): string | null {
  const named = new Set(
    questionSentences(message).flatMap((s) =>
      [...s.matchAll(/\b(?:options?|paths?|scenarios?|plans?)\s+([A-H])\b/g)].map((m) => m[1]),
    ),
  );
  return named.size === 1 ? [...named][0] : null;
}

/** Why a home option cannot be calculated (PR #64), in the Plan view's words. */
export const POST_PURCHASE_BUDGET_LINE =
  'The home options can’t be calculated with these housing costs: after the purchase nothing would be left in necessities, so there is no monthly budget to measure emergency cash against. You can check the housing cost after the purchase in Edit goal details.';
const unavailableLine = (x: HomeOption, savesFirst: readonly string[]) =>
  x.unavailableReason === 'post_purchase_budget'
    ? POST_PURCHASE_BUDGET_LINE
    : `Option ${x.id} isn’t shown because your current path saves for ${list(savesFirst)} before the home, and the home options plan for the home alone.`;

/**
 * An earlier goal is missing a figure (PR #64): the home is not timed, and the first missing
 * figure is asked for, one question at a time. Options B to D remain, for the home alone.
 */
function waitingLine(first: string, waiting: { name: string; missing: string[] }[]): string {
  const gaps = waiting.flatMap((w) => w.missing.map((m) => `the ${m} for the ${w.name}`));
  const [w] = waiting;
  const ask =
    w.missing[0] === 'amount already saved'
      ? `How much have you already saved for the ${w.name}?`
      : `What is the ${w.missing[0]} for the ${w.name}?`;
  return `I can’t time the home purchase on your current path yet: it saves for ${first} first, and I don’t have ${list(gaps)}. ${ask} Options B to D in the Plan view plan for the home alone in the meantime.`;
}

function homeTimeline(message: string, c: AdvisorContext): string {
  const o = c.options;
  if (o?.kind !== 'home') return homeMissing(c);
  const savesFirst = o.currentPath?.savesFirst ?? [];
  // A named option is the one answered; it is never silently replaced by the current path.
  const named = namedOption(message);
  if (named) {
    const x = o.options.find((r) => r.id === named);
    if (!x)
      return `Option ${named} isn’t one of your current options. The Plan view lists the ones that apply.`;
    if (x.unavailableReason) return unavailableLine(x, savesFirst);
    if (x.status !== 'ready' || x.homeCashReadyMonth === null) {
      const name = optionName(x);
      return `${name[0].toUpperCase()}${name.slice(1)} isn’t available yet; the Plan view shows what it needs.`;
    }
    return join(
      `On ${optionName(x)}, the home cash is ready in month ${x.homeCashReadyMonth}${vsTarget(x.monthsVsTarget)}.`,
      basisLine([x.basis]),
    );
  }
  // Another goal first: the current path is Picture's timeline, never the home-only option A.
  if (o.currentPath) {
    const first = list(o.currentPath.savesFirst);
    const waiting = o.currentPath.waitingOn;
    if (waiting.length) return waitingLine(first, waiting);
    return o.currentPath.homeCashReadyMonth === null
      ? `I can’t time the home purchase on your current path yet: it saves for ${first} first, and the Picture shows what it still needs.`
      : join(
          `On your current path, which saves for ${first} first, the home cash is ready in month ${o.currentPath.homeCashReadyMonth}.`,
          basisLine([o.currentPath.basis]),
        );
  }
  const a = o.options.find((x) => x.id === 'A') ?? o.options[0];
  if (a?.unavailableReason) return unavailableLine(a, savesFirst);
  if (!a || a.status !== 'ready' || a.homeCashReadyMonth === null)
    return 'I can’t time the home purchase yet: the current path needs more information, shown in the Plan view.';
  return join(
    `On ${optionName(a)}, the home cash is ready in month ${a.homeCashReadyMonth}${vsTarget(a.monthsVsTarget)}.`,
    basisLine([a.basis]),
  );
}

function homeCompare(message: string, c: AdvisorContext): string {
  const o = c.options;
  if (o?.kind !== 'home') return homeMissing(c);
  const named = new Set([...message.matchAll(LETTERED)].map((m) => m[1]));
  for (const m of message.matchAll(/\b(?:or|and|vs\.?|versus|against)\s+([A-D])\b/g))
    named.add(m[1]);
  const rows = (
    named.size
      ? o.options.filter((x) => named.has(x.id))
      : o.options.filter((x) => 'AB'.includes(x.id))
  ).slice(0, 3);
  if (!rows.length) return homeMissing(c);
  const said = rows.map((x) => {
    const name = optionName(x);
    const Name = `${name[0].toUpperCase()}${name.slice(1)}`;
    if (x.unavailableReason) return unavailableLine(x, o.currentPath?.savesFirst ?? []);
    if (x.status !== 'ready' || x.homeCashReadyMonth === null)
      return `${Name} isn’t available yet; the Plan view shows what it needs.`;
    const reserve =
      x.reserveFullMonth === null
        ? 'nothing added to the reserve'
        : `the reserve full in month ${x.reserveFullMonth}`;
    const after =
      x.monthsCoveredAfterPurchase === null
        ? ''
        : x.monthsCoveredAfterPurchase === 0
          ? ', and no emergency cash left after the purchase'
          : `, and emergency cash covering about ${x.monthsCoveredAfterPurchase.toFixed(1)} months after the purchase`;
    return `${Name}: home cash ready in month ${x.homeCashReadyMonth}${vsTarget(x.monthsVsTarget)}, ${reserve}${after}.`;
  });
  return join(
    ...new Set(said),
    'Which matters more is your decision; nothing changes until you choose an option in the Plan view.',
    basisLine(rows.map((x) => x.basis)),
  );
}

function coverage(c: AdvisorContext): string {
  const s = c.safety;
  if (s.status === 'needs') return cannot('say how long your emergency cash would last', s.missing);
  const target =
    s.stillNeededCents > 0
      ? `Your ${s.targetMonths}-month target is ${money(s.reserveTargetCents)}, so ${money(s.stillNeededCents)} more would get you there.`
      : `That meets your ${s.targetMonths}-month target of ${money(s.reserveTargetCents)}.`;
  return join(
    `Your emergency cash of ${money(s.emergencySavingsCents)} covers about ${s.monthsCovered.toFixed(1)} months of a hard month’s spending (${money(s.hardMonthBudgetCents)} a month: necessities, other required bills and part of meals out and fun, with optional travel left out).`,
    target,
    basisLine([s.basis]),
  );
}

function investments(message: string, c: AdvisorContext): string {
  const f = c.freedom;
  if (f.status === 'needs') return cannot('say what your investments would cover', f.missing);
  const o = c.options?.kind === 'retirement' ? c.options : null;
  const asked = askedAmounts(message);
  const pick = o
    ? asked.length
      ? o.options.find((x) => asked.includes(x.monthlyCents))
      : o.options.find((x) => x.id === c.plan?.chosenOptionId)
    : undefined;
  return join(
    `At the illustrative ${c.withdrawalRatePercent}% withdrawal rate, your ${money(f.eligibleInvestmentsCents)} in investments would fund about ${f.lifestyleCoverageMonthsPerYear.toFixed(1)} months a year of your ${money(f.lifestyleCostPerYearCents)} a year lifestyle.`,
    pick
      ? `Adding ${money(pick.monthlyCents)} a month for 12 months (${money(pick.addedOverTwelveMonthsCents)} in total, with no growth assumed) would raise that to about ${pick.coverageWithThatAddedMonthsPerYear.toFixed(1)} months a year.`
      : '',
    'The withdrawal rate is a model assumption, not a forecast or a guarantee.',
    basisLine([f.basis, ...(pick && o ? [o.basis] : [])]),
  );
}

function capacity(c: AdvisorContext): string {
  const t = c.today;
  if (t.status === 'blocked' || t.availableToSaveCents === null)
    return cannot('say how much you can save each month', t.missing);
  const unassigned =
    t.plannedMonthlySavingsCents !== null && t.notYetAllocatedCents !== null
      ? `Of that, ${money(t.plannedMonthlySavingsCents)} is your planned savings and ${money(t.notYetAllocatedCents)} isn’t allocated yet.`
      : '';
  return join(
    t.availableToSaveCents > 0
      ? `After spending, about ${money(t.availableToSaveCents)} a month is available to save.`
      : 'After spending, nothing is left over to save each month right now.',
    t.availableToSaveCents > 0 ? unassigned : '',
    basisLine([t.basis]),
  );
}

/**
 * The deterministic answer to a supported question, or null when the message asks none of them
 * or there is no engine view. Built only from `AdvisorContext` figures, so it agrees with the
 * views by construction; when an input is missing it says which instead of giving a figure.
 */
export function answerLine(message: string, c: AdvisorContext | null): string | null {
  const topic = answerTopic(message);
  if (!topic || !c) return null;
  switch (topic) {
    case 'reserve_timeline':
      return reserveTimeline(message, c);
    case 'home_timeline':
      return homeTimeline(message, c);
    case 'home_compare':
      return homeCompare(message, c);
    case 'coverage':
      return coverage(c);
    case 'investments':
      return investments(message, c);
    case 'capacity':
      return capacity(c);
  }
}
