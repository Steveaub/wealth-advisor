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
import {
  clarifyingQuestion,
  factProblem,
  fieldsNamed,
  isCorrection,
  moneyExpressions,
  numericToken,
  oneFieldPerAmount,
} from './money-meaning';
import { statedTreatment } from './debt-treatment';
import { askedField, questions, questionTemplate } from './questions';

export { questions };
/**
 * The one figure to ask for next (PR #65): the first in decision order that is neither confirmed
 * nor waiting for review. Take-home pay and the spending breakdown come first (Today), then
 * emergency cash and the monthly set-aside (Safety and goal timing), then the rest. `pending`
 * names figures noted this turn that are not in `input.state` yet.
 */
export function nextField(input: IntakeRequest, pending: readonly Field[] = []): Field | 'goals' {
  const c = confirmed(input.state);
  // Retirement goes first only when THIS message is about retirement and it is still unanswered.
  if (
    /retir|work optional/i.test(input.message) &&
    !currentFinancesRequested(input) &&
    !hasAnswer(input, 'monthlyRetirementSpendingCents')
  )
    return 'monthlyRetirementSpendingCents';
  return (
    ORDER.find(
      (f) =>
        c[f] === undefined &&
        !pending.includes(f) &&
        !input.state.facts.some(
          (p) => p.field === f && ['proposed', 'estimated'].includes(p.status),
        ),
    ) ?? 'goals'
  );
}
const ORDER: Field[] = [
  'monthlyIncomeCents',
  'monthlyEssentialsCents',
  'monthlyCommittedCents',
  'monthlyDiningEntertainmentCents',
  // Optional travel is asked with the rest of the breakdown; nothing waits on it but Today.
  'monthlyDiscretionaryTravelCents',
  'emergencySavingsCents',
  'monthlySavingsCents',
  'eligibleInvestmentsCents',
  'debtCents',
  'householdNote',
  'incomeType',
  'emergencyTargetMonths',
];
/** Figures that describe the household rather than its money; asked after the money. */
export const PROFILE_FIELDS: readonly Field[] = [
  'householdNote',
  'incomeType',
  'emergencyTargetMonths',
];

export { askedField };

/** Figures the app may ask about, whoever suggests them: the intake order and retirement. */
const ASKABLE: readonly Field[] = [...ORDER, 'monthlyRetirementSpendingCents', 'retirementAge'];

/**
 * The one field the app asks about next (PR #65 architectural correction). Gemini may suggest a
 * field; the app uses the suggestion only when it is a figure the intake asks for and has no
 * answer yet (confirmed, proposed or estimated). Otherwise the app's own order decides. Either
 * way the question is that field's template: Gemini's own question text is never asked.
 */
export function selectedField(input: IntakeRequest, suggested?: Field | null): Field | 'goals' {
  if (suggested && ASKABLE.includes(suggested) && !hasAnswer(input, suggested)) return suggested;
  return nextField(input);
}
export { numericToken };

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
    // Where a payment is counted changes the hard-month budget: only a plain statement linking
    // that payment to the bills is taken, whoever proposed it; otherwise the person is asked.
    if (raw !== 'unknown' && statedTreatment(input) !== raw) return null;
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
/** The app's own goal labels; a model's goal name is never shown (Codex PR #67 finding 2). */
export const GOAL_LABELS: Record<IntakeGoal['kind'], string> = {
  home: 'Home purchase',
  retirement: 'Retirement',
  education: 'Education',
  travel: 'Travel',
  vehicle: 'Vehicle',
  custom: 'Personal goal',
};
/**
 * A goal's target needs its own evidence: the amount must sit in the same single clause as the
 * goal's quote. A quote that spans sentences or joined clauses ("I want a home. I have $80,000
 * invested.") can carry figures that belong to something else, so the goal is kept with its
 * target unknown, to be asked about, rather than guessed. Structural, not a vocabulary list.
 */
const MULTI_CLAUSE = /[.!?;]\s|,\s*(?:and|but|while)\s|\s(?:and|but|while)\s+(?:i|we|my|our)\b/i;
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
    // An unsupported target leaves the goal itself standing, with the target unknown.
    if (
      n !== undefined &&
      !MULTI_CLAUSE.test(evidence.trim()) &&
      tokens.some((t) => numericToken(t) === n)
    )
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
  reason = 'AI replies are off or unavailable. No new message was sent to any provider.',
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
  // Amounts the labelled patterns did not read (PR #65): each is read by the figure its own
  // clause names, or, when it is the message's only amount and names none, as the answer to the
  // question just asked. Only figures not yet confirmed or waiting for review are filled this
  // way; a change to one goes through a correction. Every amount is still judged by proposedFact.
  const amounts = moneyExpressions(input.message);
  const asked = askedField(input);
  for (const e of amounts) {
    // Only an amount a pattern turned into a note is taken; a pattern can reach across a
    // clause ("necessities and have $12,000") and be refused.
    const covered = facts.some((f) => {
      const at = input.message.indexOf(f.evidence);
      return at >= 0 && at <= e.start && e.end <= at + f.evidence.length;
    });
    if (covered) continue;
    const refused = attempts.findIndex((a) => a.evidence.endsWith(e.text));
    const named = fieldsNamed(e.clause);
    const lone =
      amounts.length === 1 && asked?.endsWith('Cents') && !isCorrection(input.message)
        ? [asked]
        : [];
    const candidates = (named.length ? named : lone).filter((f) => !hasAnswer(input, f));
    if (candidates.length !== 1) continue;
    // The amount is read in its own clause now: a pattern's refused reading is not asked about.
    if (refused >= 0) attempts.splice(refused, 1);
    const evidence = e.clause.trim();
    attempts.push({ field: candidates[0], raw: e.text, evidence });
    const fact = proposedFact(input, candidates[0], e.text, evidence);
    if (fact) facts.push(fact);
  }
  // One occurrence of an amount is one note: never two additive categories (shared with Gemini).
  facts.splice(0, facts.length, ...oneFieldPerAmount(input, facts));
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
        : 'This local fallback has limited language understanding. You can rephrase or return to this topic when AI replies are available. ';
  return {
    mode: 'local',
    ...diagnostic,
    notice: reason,
    reply: prefix + (clarify ?? questionTemplate(nextField(next), next.state)),
    facts,
    goals,
  };
}
