import { randomUUID } from 'node:crypto';
import {
  confirmed,
  matchEvidence,
  validValue,
  type FallbackReason,
  type Field,
  type IntakeRequest,
  type IntakeResponse,
  type Fact,
  type IntakeGoal,
} from './contracts';
import {
  currentFinancesRequested,
  currentFinancesReply,
  pendingAcknowledgement,
  debtGoalTradeoff,
  hasAnswer,
} from './response-selection';
import { clarifyingQuestion, factProblem, numericToken } from './money-meaning';

export const questions: Record<Field | 'goals', string> = {
  householdNote: 'Who shares your finances or relies on your income?',
  dependents: 'How many people rely on your income?',
  incomeType: 'Does your income stay fairly steady, or does it change month to month?',
  monthlyIncomeCents: 'About how much does your household take home each month, after tax?',
  monthlyEssentialsCents:
    'About how much goes to necessities each month, such as housing, groceries and necessary travel?',
  monthlyCommittedCents:
    'What other must-pay bills, including minimum debt payments, are not in that amount?',
  monthlyDiningEntertainmentCents: 'About how much goes to meals out and fun each month?',
  monthlyDiscretionaryTravelCents: 'How much do you set aside for optional travel each month?',
  monthlySavingsCents: 'How much do you usually set aside each month?',
  emergencySavingsCents: 'How much cash is set aside just for emergencies?',
  eligibleInvestmentsCents:
    'How much is invested and usable for your future, separate from emergency cash?',
  debtCents:
    'What debts would you like us to account for, including a zero balance if there are none?',
  debtRatePercent: 'What interest rate applies to that debt?',
  monthlyDebtPaymentCents: 'How much are you paying toward that debt each month?',
  debtPaymentTreatment: 'Is that debt payment already included in your other bills?',
  monthlyRetirementSpendingCents:
    'What monthly lifestyle spending would you like retirement to cover, in today’s dollars?',
  retirementAge: 'At what age would you like work to become optional?',
  emergencyTargetMonths: 'How many months of backup cash would feel right for your household?',
  goals: 'What would you like your money to help you do?',
};
export function nextField(input: IntakeRequest): Field | 'goals' {
  const c = confirmed(input.state);
  // Retirement goes first only when THIS message is about retirement and it is still unanswered.
  if (
    /retir|work optional/i.test(input.message) &&
    !currentFinancesRequested(input) &&
    !hasAnswer(input, 'monthlyRetirementSpendingCents')
  )
    return 'monthlyRetirementSpendingCents';
  const order: Field[] = [
    'householdNote',
    'monthlyIncomeCents',
    'incomeType',
    'monthlyEssentialsCents',
    'monthlyCommittedCents',
    'monthlyDiningEntertainmentCents',
    'emergencySavingsCents',
    'eligibleInvestmentsCents',
    'debtCents',
    'monthlySavingsCents',
    'emergencyTargetMonths',
  ];
  return (
    order.find(
      (f) =>
        c[f] === undefined &&
        !input.state.facts.some(
          (p) => p.field === f && ['proposed', 'estimated'].includes(p.status),
        ),
    ) ?? 'goals'
  );
}
export { numericToken };

/** "Not included", "isn't part of": a negated inclusion, which is never read as included. */
const NOT_INCLUDED =
  /\b(?:not|isn['’]t|aren['’]t|wasn['’]t|never)\b[^.!?]{0,20}\b(?:included|counted|part of|in (?:the|our|my|that|those))\b/i;
const INCLUDED = /\b(?:included|includes?|counted|part of|already (?:in|inside|within)|covers?)\b/i;
const SEPARATE =
  /\b(?:separate(?:ly)?|on top|in addition|plus|extra|outside|excluded|not (?:included|counted|part of))\b|\b(?:isn['’]t|aren['’]t) (?:included|counted|part of)\b/i;

function statesTreatment(said: string, treatment: string): boolean {
  if (treatment === 'included') return INCLUDED.test(said) && !NOT_INCLUDED.test(said);
  return SEPARATE.test(said) || NOT_INCLUDED.test(said);
}

/** The person's whole sentence around a quote (a model may quote only part of it). */
function sentenceAround(message: string, quote: string): string {
  const at = message.indexOf(quote);
  if (at < 0) return quote;
  const ends = /[.!?](?=\s|$)/g;
  let start = 0;
  let end = message.length;
  for (const m of message.matchAll(ends)) {
    if (m.index < at) start = m.index + 1;
    else if (m.index >= at + quote.length - 1) {
      end = m.index + 1;
      break;
    }
  }
  return message.slice(start, end);
}

export function proposedFact(
  input: IntakeRequest,
  field: Field,
  raw: string,
  evidence: string,
  estimated = false,
): Fact | null {
  const quote = matchEvidence(input.message, evidence);
  if (quote === null) return null;
  evidence = quote;
  let value: number | string;
  if (field === 'householdNote') {
    value = evidence.slice(0, 300);
  } else if (field === 'debtPaymentTreatment') {
    if (!['included', 'separate', 'unknown'].includes(raw)) return null;
    // Where a payment is counted changes the hard-month budget, so it is read from the person's
    // own sentence, never taken from a quote that only names the loan (live test, 2026-11-19).
    if (raw !== 'unknown' && !statesTreatment(sentenceAround(input.message, evidence), raw))
      return null;
    value = raw;
  } else if (field === 'incomeType') {
    if (!['salary', 'variable', 'seasonal', 'mixed'].includes(raw)) return null;
    value = raw;
  } else {
    const n = numericToken(raw);
    if (n === undefined) return null;
    if (field.endsWith('Cents')) {
      // Judged in the person's own words: its period, tax basis and role, whoever proposed it.
      if (factProblem(input, field, n, evidence).problem) return null;
      value = Math.round(n * 100);
    } else {
      const tokens = evidence.match(/\$?\d[\d,]*(?:\.\d{1,2})?[kKmM]?\b/g) ?? [];
      if (!tokens.some((t) => numericToken(t) === n)) return null;
      value = n;
    }
  }
  if (!validValue(field, value)) return null;
  const estimate = estimated || /about|around|roughly|estimate|approximately/i.test(evidence);
  return {
    id: randomUUID(),
    field,
    value,
    evidence,
    turnId: input.turnId,
    status: estimate ? 'estimated' : 'proposed',
    estimated: estimate,
    source: 'user_report',
  };
}
export function proposedGoal(
  input: IntakeRequest,
  kind: IntakeGoal['kind'],
  name: string,
  evidence: string,
  target: string | null = null,
  estimated = false,
): IntakeGoal | null {
  const quote = matchEvidence(input.message, evidence);
  if (quote === null) return null;
  evidence = quote;
  if (
    input.state.goals.some(
      (g) =>
        g.kind === kind &&
        g.name.toLowerCase() === name.toLowerCase() &&
        !['discarded', 'superseded'].includes(g.status),
    ) &&
    target === null
  )
    return null;
  let targetCents: number | null = null;
  if (target !== null && kind !== 'retirement') {
    const n = numericToken(target);
    const tokens = evidence.match(/\$?\d[\d,]*(?:\.\d{1,2})?[kKmM]?\b/g) ?? [];
    if (n === undefined || !tokens.some((t) => numericToken(t) === n)) return null;
    targetCents = Math.round(n * 100);
  }
  return {
    id: randomUUID(),
    kind,
    name,
    evidence,
    targetCents,
    turnId: input.turnId,
    status: estimated ? 'estimated' : 'proposed',
    estimated,
    source: 'user_report',
  };
}
/** Words allowed between a balance's name and its amount (and nothing else). */
const BALANCE_GAP = String.raw`\s*(?:(?:is|are|was|of|at|has|have|holds?|now|currently|totals?|sits|stands|right|about|around|roughly|[:=-])\s*){0,4}`;

export function localDiscovery(
  input: IntakeRequest,
  reason = 'Gemini is off or unavailable. No new message was sent to Google.',
  fallbackReason?: FallbackReason,
): IntakeResponse {
  const diagnostic = fallbackReason ? { fallbackReason } : {};
  const facts: Fact[] = [];
  const goals: IntakeGoal[] = [];
  const attempts: { field: Field; raw: string; evidence: string }[] = [];
  const patterns: Partial<Record<Field, RegExp>> = {
    monthlyIncomeCents:
      /(?:take home|bring home|after.tax income|net income|monthly income|income (?:is|to))[^\d$]{0,30}(\$?\d[\d,]*(?:\.\d{1,2})?[km]?)/i,
    dependents: /(\d+) (?:kids|children|dependents)/i,
    monthlyEssentialsCents:
      /(?:necessities|essentials|essential bills)[^\d$]{0,20}(\$?\d[\d,]*(?:\.\d{1,2})?[km]?)/i,
    monthlyCommittedCents:
      /(?:other must.pay bills|other commitments|minimum debt payments)[^\d$]{0,20}(\$?\d[\d,]*(?:\.\d{1,2})?[km]?)/i,
    monthlyDiningEntertainmentCents:
      /(?:meals out|dining|fun spending)[^\d$]{0,20}(\$?\d[\d,]*(?:\.\d{1,2})?[km]?)/i,
    // A balance follows its name directly ("emergency fund is $12,000"); it never reaches
    // across a clause ("emergency fund and can save $1,500" is not a $1,500 balance).
    emergencySavingsCents: new RegExp(
      String.raw`(?:emergency savings|emergency cash|emergency fund)${BALANCE_GAP}(\$?\d[\d,]*(?:\.\d{1,2})?[km]?)`,
      'i',
    ),
    eligibleInvestmentsCents: new RegExp(
      String.raw`(?:usable investments|investments|invested)${BALANCE_GAP}(\$?\d[\d,]*(?:\.\d{1,2})?[km]?)`,
      'i',
    ),
    debtCents:
      /(?:debt balance|debts? (?:is|are|of|to))[^\d$]{0,20}(\$?\d[\d,]*(?:\.\d{1,2})?[km]?)/i,
    debtRatePercent: /(?:interest rate|APR)[^\d]{0,15}(\d+(?:\.\d{1,2})?)\s*%/i,
    monthlyDebtPaymentCents:
      /(?:paying|payment(?: is| of)?)[^\d$]{0,15}(\$?\d[\d,]*(?:\.\d{1,2})?)\s*(?:a |per |each )month/i,
    monthlySavingsCents: /(?:set aside|save monthly)[^\d$]{0,20}(\$?\d[\d,]*(?:\.\d{1,2})?[km]?)/i,
    monthlyRetirementSpendingCents: new RegExp(
      [
        String.raw`(?:retirement spending|retire on|retirement lifestyle)[^\d$]{0,20}(\$?\d[\d,]*(?:\.\d{1,2})?[km]?)\s*(?:a |per |each )?month`,
        String.raw`\bretire\b[^.!?]{0,40}?\b(?:spend|spending|live on)\b[^\d$.]{0,20}(\$?\d[\d,]*(?:\.\d{1,2})?[km]?)\s*(?:a |per |each )?month`,
        String.raw`\b(?:spend|spending|live on)\b[^\d$.]{0,20}(\$?\d[\d,]*(?:\.\d{1,2})?[km]?)\s*(?:a |per |each )?month(?:ly)?\b[^.!?]{0,25}\bretire(?:ment|d)?\b`,
      ].join('|'),
      'i',
    ),
    retirementAge: /\bretire (?:at|by) (?:age )?(\d{2})\b/i,
  };
  for (const [field, pattern] of Object.entries(patterns)) {
    const m = input.message.match(pattern);
    if (m) {
      const raw = m.slice(1).find(Boolean)!;
      attempts.push({ field: field as Field, raw, evidence: m[0] });
      const fact = proposedFact(input, field as Field, raw, m[0]);
      if (fact) facts.push(fact);
    }
  }
  const inclusion = input.message.match(/[^.!?]*already included in[^.!?]*/i);
  if (inclusion && facts.some((f) => f.field === 'monthlyDebtPaymentCents')) {
    const detail = proposedFact(input, 'debtPaymentTreatment', 'included', inclusion[0]);
    if (detail) facts.push(detail);
  }
  if (/married|partner|single parent/i.test(input.message)) {
    const f = proposedFact(input, 'householdNote', '', input.message);
    if (f) facts.push(f);
  }
  for (const [kind, pattern, name] of [
    ['home', /\bhome purchase|buy a (?:bigger )?(?:home|house)\b/i, 'Home purchase'],
    ['retirement', /\bretire(?:ment)?\b/i, 'Retirement'],
    ['education', /\beducation|college\b/i, 'Education'],
    ['travel', /\btravel|vacation\b/i, 'Travel'],
    ['vehicle', /\bvehicle|buy a car\b/i, 'Vehicle'],
  ] as const) {
    const m = input.message.match(pattern);
    if (m && !(kind === 'retirement' && currentFinancesRequested(input))) {
      const g = proposedGoal(input, kind, name, m[0]);
      if (g) goals.push(g);
    }
  }
  const next = {
    ...input,
    state: { facts: [...input.state.facts, ...facts], goals: [...input.state.goals, ...goals] },
  };
  if (currentFinancesRequested(input))
    return {
      mode: 'local',
      ...diagnostic,
      notice: reason,
      reply: currentFinancesReply(next),
      intent: 'current_finances',
      facts,
      goals,
    };
  if (
    facts.some((f) => f.field === 'debtRatePercent') &&
    next.state.goals.some(
      (g) => g.kind === 'home' && !['discarded', 'superseded'].includes(g.status),
    )
  )
    return {
      mode: 'local',
      ...diagnostic,
      intent: 'answer_question',
      notice: reason,
      reply:
        pendingAcknowledgement(facts) +
        (hasAnswer(next, 'debtPaymentTreatment')
          ? 'The payment detail is not added to your bills again. '
          : '') +
        debtGoalTradeoff(),
      facts,
      goals,
    };
  if (
    /\b(?:home|house)\b/i.test(input.message) &&
    /talk about|focus on|what about|tell me|switch|instead/i.test(input.message)
  )
    return {
      mode: 'local',
      ...diagnostic,
      notice: reason,
      reply:
        'We can focus on the home goal and come back to the other questions. What timing do you have in mind for the purchase?',
      facts,
      goals,
    };
  const clarify = clarifyingQuestion(input, attempts);
  const prefix = /emergency.*\?|what.*emergency|how.*emergency/i.test(input.message)
    ? 'Emergency savings are cash for unexpected costs or a stretch without income. Keep them separate from investments and planned purchases. We can come back to the rest. '
    : facts.length || goals.length
      ? 'I’ve made notes for you to review. Until you confirm them, they’re used only in figures marked preliminary. '
      : clarify
        ? ''
        : 'This local fallback has limited language understanding. You can rephrase or return to this topic when Gemini is available. ';
  return {
    mode: 'local',
    ...diagnostic,
    notice: reason,
    reply: prefix + (clarify ?? questions[nextField(next)]),
    facts,
    goals,
  };
}
