/**
 * Financial output validation for model prose.
 *
 * Every number in model text is read as a typed quantity (value + unit + period) and must
 * match a typed source: what the person wrote, an active profile fact (typed by its field)
 * or a deterministic engine result. A bare scalar match is never enough: age 60 cannot
 * ground "60%", and an emergency balance cannot ground "$27,000 a month".
 *
 * Processing only keeps or drops whole sentences. It never edits a sentence, so it cannot
 * change a figure; a final invariant check enforces that.
 */
import { contextForRequest, contextQuantities } from '@/lib/advisor/engine-context';
import { DEFAULT_ASSUMPTIONS, percent } from '@/lib/finance/assumptions';
import type { Fact, Field, IntakeRequest } from './contracts';
import { intakeSummary } from './finance';
import { BUCKET_WORDS } from './bucket-words';

export type Unit = 'usd' | 'percent' | 'months' | 'years' | 'age' | 'count' | 'none';
export type Period = 'month' | 'year' | null;
export interface Quantity {
  value: number;
  unit: Unit;
  period: Period;
  /** Exact source characters, used by the no-alteration invariant. */
  text: string;
  start: number;
  end: number;
}
export type ProseAdjustment =
  | 'ungrounded_number'
  | 'model_figure'
  | 'embedded_question'
  | 'guarantee_claim'
  | 'repeated_question'
  | 'question_replaced'
  | 'unsupported_cashflow_claim'
  | 'action_claim'
  | 'contradicts_answer'
  | 'dangling_lead_in'
  | 'invariant_failed';

/** The illustrative withdrawal assumption the freedom engine applies (FINANCIAL_RULES). */
export const WITHDRAWAL_ASSUMPTION_PERCENT = percent(DEFAULT_ASSUMPTIONS.withdrawalRate);

// ---------------------------------------------------------------------------
// Typed quantity reading
// ---------------------------------------------------------------------------

const DIGITS =
  /(?<![\w.])(\$\s?)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:(k|m)\b|\s?(thousand|million|billion)\b)?(\s?(?:%|percent\b|per cent\b))?/gi;
const SMALL: Record<string, number> = {
  zero: 0,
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
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};
const SCALE: Record<string, number> = { thousand: 1e3, million: 1e6, billion: 1e9 };
const WORD = `(?:${[...Object.keys(SMALL), 'hundred', ...Object.keys(SCALE)].join('|')})`;
const WORDS = new RegExp(`\\b${WORD}(?:(?:[\\s-]+(?:and[\\s-]+)?)${WORD})*\\b`, 'gi');

function wordsValue(text: string): number {
  let total = 0,
    current = 0;
  for (const w of text.toLowerCase().split(/[\s-]+/)) {
    if (w in SMALL) current += SMALL[w];
    else if (w === 'hundred') current = (current || 1) * 100;
    else if (w in SCALE) {
      total += (current || 1) * SCALE[w];
      current = 0;
    }
  }
  return total + current;
}

/** Unit and period from the words around a number, the same way for every source. */
function classify(
  text: string,
  start: number,
  end: number,
  money: boolean,
  percent: boolean,
): { unit: Unit; period: Period } {
  const after = text.slice(end, end + 40).toLowerCase();
  const before = text.slice(Math.max(0, start - 40), start).toLowerCase();
  const periodOf = (rest: string): Period => {
    const m = rest.match(
      /^\s*(?:(?:a|per|each|every|\/)\s*(month|mo|year|yr)\b|(monthly|annually|yearly|annual)\b)/,
    );
    if (!m) return null;
    return /^(month|mo|monthly)$/.test(m[1] ?? m[2]) ? 'month' : 'year';
  };
  if (percent) return { unit: 'percent', period: periodOf(after) };
  const dollars = after.match(/^\s*(?:dollars?|usd)\b/);
  if (money || dollars)
    return { unit: 'usd', period: periodOf(after.slice(dollars?.[0].length ?? 0)) };
  if (/^\s*(?:-\s*)?(?:years?|yrs?)(?:\s+|-)old\b/.test(after) || /\b(?:age|aged)\s*$/.test(before))
    return { unit: 'age', period: null };
  if (/\b(?:at|by|until)\s*$/.test(before) && /retir/.test(before))
    return { unit: 'age', period: null };
  // One adjective may sit between a number and its noun: "2.8 lifestyle months".
  const noun = after.match(
    /^\s*(?:-\s*)?(?:(?!(?:a|an|the|per|each|every)\s)[a-z]+\s+)?(months?|years?|yrs?|kids?|children|child|dependents?|people)\b/,
  );
  if (noun) {
    const unit: Unit = /^month/.test(noun[1])
      ? 'months'
      : /^(year|yr)/.test(noun[1])
        ? 'years'
        : 'count';
    return { unit, period: periodOf(after.slice(noun[0].length)) };
  }
  // In this domain an amount "a month" or "per year" with no other unit is money.
  const period = periodOf(after);
  return { unit: period ? 'usd' : 'none', period };
}

interface Token {
  value: number;
  start: number;
  end: number;
  money: boolean;
  percent: boolean;
  /** Spelled-out number without a scale word; only a figure when it has a unit. */
  bareWord: boolean;
}

/** Numeric spans, digits or spelled out. Plan labels such as 401(k) are names, not amounts. */
export function tokens(text: string): Token[] {
  const found: Token[] = [];
  for (const m of text.matchAll(DIGITS)) {
    const start = m.index!,
      end = start + m[0].length;
    if (/^\([a-z]\)/i.test(text.slice(end))) continue;
    const suffix = m[4]?.toLowerCase();
    const scale =
      suffix === 'k' ? 1e3 : suffix === 'm' ? 1e6 : m[5] ? SCALE[m[5].toLowerCase()] : 1;
    found.push({
      value: Number(`${m[2].replaceAll(',', '')}${m[3] ?? ''}`) * scale,
      start,
      end,
      money: Boolean(m[1] || m[4] || m[5]),
      percent: Boolean(m[6]),
      bareWord: false,
    });
  }
  for (const m of text.matchAll(WORDS)) {
    const start = m.index!,
      end = start + m[0].length;
    if (found.some((q) => start < q.end && q.start < end)) continue;
    const scaled = /hundred|thousand|million|billion/i.test(m[0]);
    const percent = /^\s*(?:percent|per cent)\b/i.test(text.slice(end));
    found.push({
      value: wordsValue(m[0]),
      start,
      end,
      money: scaled && !percent,
      percent,
      bareWord: !scaled,
    });
  }
  return found.sort((a, b) => a.start - b.start);
}

const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });

/** Sentences, merged wherever a boundary would cut through a number. */
export function sentences(text: string): { text: string; start: number }[] {
  const spans = tokens(text);
  const out: { text: string; start: number }[] = [];
  for (const s of segmenter.segment(text)) {
    const prev = out.at(-1);
    if (prev && spans.some((q) => q.start < s.index && q.end > s.index)) prev.text += s.segment;
    else out.push({ text: s.segment, start: s.index });
  }
  return out;
}

/**
 * Reads every quantity in text. Unit and period come only from the number's own
 * sentence, so dropping a neighbouring sentence can never change how a figure reads.
 */
export function quantities(text: string): Quantity[] {
  return sentences(text).flatMap((s) =>
    tokens(s.text).flatMap((t) => {
      const { unit, period } = classify(s.text, t.start, t.end, t.money, t.percent);
      if (t.bareWord && unit === 'none') return [];
      return [
        {
          value: t.value,
          unit,
          period,
          text: s.text.slice(t.start, t.end),
          start: s.start + t.start,
          end: s.start + t.end,
        },
      ];
    }),
  );
}

// ---------------------------------------------------------------------------
// Typed sources
// ---------------------------------------------------------------------------

export type Source = Pick<Quantity, 'value' | 'unit' | 'period'> & {
  origin: 'user_text' | 'profile' | 'engine';
};

function factQuantity(field: Field, value: number): Omit<Source, 'origin'> {
  if (field.endsWith('Cents'))
    return {
      value: value / 100,
      unit: 'usd',
      period: field.startsWith('monthly') ? 'month' : null,
    };
  const unit: Record<string, Unit> = {
    debtRatePercent: 'percent',
    retirementAge: 'age',
    dependents: 'count',
    emergencyTargetMonths: 'months',
  };
  return { value, unit: unit[field] ?? 'none', period: null };
}

/**
 * What model prose may restate: the person's own words, active (not discarded or
 * superseded) profile facts typed by their field, and deterministic engine results,
 * which use confirmed facts only.
 */
export function groundingSources(input: IntakeRequest): Source[] {
  const sources: Source[] = [];
  for (const text of [
    input.message,
    ...input.history.filter((h) => h.role === 'user').map((h) => h.text),
  ])
    for (const q of quantities(text))
      sources.push({ value: q.value, unit: q.unit, period: q.period, origin: 'user_text' });
  for (const f of input.state.facts as Fact[])
    if (!['discarded', 'superseded'].includes(f.status) && typeof f.value === 'number')
      sources.push({ ...factQuantity(f.field, f.value), origin: 'profile' });
  for (const g of input.state.goals)
    if (g.targetCents !== null && !['discarded', 'superseded'].includes(g.status))
      sources.push({ value: g.targetCents / 100, unit: 'usd', period: null, origin: 'profile' });
  const { runway, funded } = intakeSummary(input.state);
  if (runway !== null)
    sources.push({
      value: Number(runway.toFixed(1)),
      unit: 'months',
      period: null,
      origin: 'engine',
    });
  if (funded !== null)
    for (const period of [null, 'year'] as const)
      sources.push({ value: Number(funded.toFixed(1)), unit: 'months', period, origin: 'engine' });
  // The rebuilt engine view, when the advisor sent its records: options, plan and progress too.
  const advisor = contextForRequest(input);
  if (advisor) for (const q of contextQuantities(advisor)) sources.push({ ...q, origin: 'engine' });
  sources.push({
    value: WITHDRAWAL_ASSUMPTION_PERCENT,
    unit: 'percent',
    period: null,
    origin: 'engine',
  });
  return sources;
}

/** Same value, same unit; a claimed period must match the source's period. */
export function isGrounded(q: Quantity, sources: Source[]): boolean {
  return sources.some(
    (s) =>
      s.unit === q.unit &&
      Math.abs(s.value - q.value) < 0.005 &&
      (q.period === null || q.period === s.period),
  );
}

// ---------------------------------------------------------------------------
// Guarantee claims: a negation counts only when it governs the guarantee word
// ---------------------------------------------------------------------------

const NEGATORS =
  /^(?:not|no|never|cannot|can't|won't|isn't|aren't|wasn't|weren't|don't|doesn't|didn't|nothing|without|nor)$/;
const CLAUSE = /[,;:()–—]|\s(?:but|and|so|yet|although|though|because|while)\s/i;

/** True when the sentence asserts a guarantee: some "guarantee" is not directly negated. */
export function assertsGuarantee(sentence: string): boolean {
  for (const clause of sentence.replace(/’/g, "'").split(CLAUSE)) {
    const words = clause.toLowerCase().match(/[a-z']+/g) ?? [];
    const negations = words.filter((w) => NEGATORS.test(w)).length;
    for (let i = 0; i < words.length; i++) {
      if (!words[i].startsWith('guarant')) continue;
      const governed = words.slice(Math.max(0, i - 3), i).some((w) => NEGATORS.test(w));
      // Double negatives ("not true that nothing is guaranteed") are treated as claims.
      if (!governed || negations !== 1) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Sentence-level bounding
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Spending versus income: only the deterministic cashflow status may support a comparison
// ---------------------------------------------------------------------------

export type CashflowStatus = 'within' | 'exceeds' | 'incomplete';
const SPEND = String.raw`\b(?:spending|spend|expenses|outgoings|bills|costs)\b`;
const INCOME = String.raw`\b(?:income|take-home|paycheck|pay|earnings)\b`;
const GAP = String.raw`[^.;:!?]{0,60}?`;
const WITHIN = [
  new RegExp(
    String.raw`${SPEND}${GAP}\b(?:below|under|less than|lower than|within|fits?|fitting|does not exceed|doesn't exceed|(?:is |are )?covered by)\b${GAP}${INCOME}`,
  ),
  new RegExp(
    String.raw`${INCOME}${GAP}\b(?:covers?|covering|exceeds?|is above|is more than|is greater than|is higher than|outpaces?)\b${GAP}${SPEND}`,
  ),
  /\b(?:surplus|money left over|left over each month|living within your means)\b/,
];
const EXCEEDS = [
  new RegExp(
    String.raw`${SPEND}${GAP}\b(?:exceeds?|exceeding|above|more than|over|higher than|greater than|outpaces?)\b${GAP}${INCOME}`,
  ),
  new RegExp(
    String.raw`${INCOME}${GAP}\b(?:does not cover|doesn't cover|falls short|below|less than|lower than)\b${GAP}${SPEND}`,
  ),
  /\b(?:shortfall each month|spending gap|living beyond your means)\b/,
];

/** Which spending-versus-income conclusion a sentence asserts, if any. */
export function cashflowClaim(sentence: string): 'within' | 'exceeds' | 'both' | null {
  const s = sentence.toLowerCase().replace(/’/g, "'");
  // Negated verbs belong to the opposite conclusion: "does not exceed" is WITHIN and
  // "does not cover" is EXCEEDS. Remove each before testing the other side's wording.
  const within = WITHIN.some((r) => r.test(s.replace(/\b(?:does not|doesn't) cover\b/g, '')));
  const exceeds = EXCEEDS.some((r) => r.test(s.replace(/\b(?:does not|doesn't) exceed\b/g, '')));
  return within && exceeds ? 'both' : within ? 'within' : exceeds ? 'exceeds' : null;
}

function problem(
  sentence: string,
  sources: Source[],
  cashflow: CashflowStatus,
  actions: ActionState,
): ProseAdjustment | null {
  if (sentence.includes('?')) return 'embedded_question';
  if (assertsGuarantee(sentence)) return 'guarantee_claim';
  if (claimsAction(sentence, actions)) return 'action_claim';
  const claim = cashflowClaim(sentence);
  if (claim && claim !== cashflow) return 'unsupported_cashflow_claim';
  if (quantities(sentence).some((q) => !isGrounded(q, sources))) return 'ungrounded_number';
  return null;
}

/**
 * The person's own plan, as the claim check needs it: each step's bucket, whether it is
 * accepted, and the contributions recorded on it (cents).
 */
export interface ActionState {
  steps: {
    bucket: 'reserve' | 'investments' | 'home' | null;
    accepted: boolean;
    contributions: number[];
  }[];
}
export const NO_ACTIONS: ActionState = { steps: [] };

const PASSIVE_CLAIM =
  /\b(?:is|are|was|were|has been|have been)\s+(?:(?:now|already|all)\s+)*(accepted|approved|added to your plan|recorded|reported|logged|transferred|completed|processed|executed|submitted|set up)\b/gi;
const OWN_CLAIM =
  /^\s*(?:done|all set)\b|^\s*(?:accepted|recorded|completed)\s*[.!]|\b(?:transfer|payment|deposit|contribution)\s+(?:went through|has cleared)\b|\bsuccessfully\s+(?:accepted|approved|recorded|reported|logged|transferred|moved|added|completed|processed|submitted)\b|\b(?:i|we)(?:['’]ve| have)?\s+(?:(?:now|already|just|went ahead and)\s+)*(?:accepted|approved|recorded|reported|logged|transferred|moved|added|updated|changed|set up|completed|processed|executed|submitted)\b/i;
const NEGATED_SUBJECT =
  /\b(?:nothing|none|not|never|no\s+(?:step|steps|contribution|contributions|money|plan|transfer|change|changes))\b[^,;]*$/i;
const PERSON_ACTS =
  '(?:once|after|when|if|until|unless|before)\\s+you\\s+(?:\\w+\\s+)?(?:accept|approve|click|confirm|report|press|tap|choose)\\b';
/** "Once you click Report, it is recorded": the condition is the clause just before the claim. */
const CONDITION_BEFORE = new RegExp(`(?:^|[,;]\\s*)${PERSON_ACTS}[^,;]*,\\s*[^,;]*$`, 'i');
/** "It is recorded only once you click Report": the condition directly follows the claim. */
const CONDITION_AFTER = new RegExp(`^\\s*(?:only\\s+)?${PERSON_ACTS}`, 'i');

const ALL_STEPS = /\b(?:all|every|each|both|everything|steps|plan)\b/i;
const CLAIM_BUCKETS: [RegExp, 'reserve' | 'investments' | 'home'][] = [
  [BUCKET_WORDS.emergency, 'reserve'],
  [BUCKET_WORDS.investments, 'investments'],
  [/\b(?:home|house|down payment)\b/i, 'home'],
];

/**
 * The steps a claim is about, read from its whole clause: "your contribution is recorded for $500
 * in investments" is about the investments step, wherever the destination is named. Every named
 * destination must have a step, or the claim is about none. Otherwise "all steps" means all of
 * them, and an unnamed claim means the plan's only step.
 */
function claimedSteps(subject: string, clause: string, state: ActionState): ActionState['steps'] {
  const named = CLAIM_BUCKETS.filter(([w]) => w.test(clause)).map(([, b]) => b);
  if (named.length)
    return named.every((b) => state.steps.some((s) => s.bucket === b))
      ? state.steps.filter((s) => s.bucket !== null && named.includes(s.bucket))
      : [];
  // An explicitly named account that we cannot classify is not the plan's only bucket.
  if (/\baccounts?\b/i.test(clause)) return [];
  if (ALL_STEPS.test(subject)) return state.steps;
  return state.steps.length === 1 ? state.steps : [];
}

/**
 * The model cannot accept, record or move anything: only the person's click on a card does. It
 * may never say it did. It may say a step is accepted, or a contribution recorded, only when the
 * very steps the sentence is about show it: every step for "all steps", the emergency step for
 * "your emergency savings step", and the stated amount among that step's recorded contributions.
 * A passive sentence is kept only when what governs it says otherwise: a negated subject
 * ("nothing is recorded…") or the person's own action in the clause right before or right after
 * the claim ("once you click Report, it is recorded"). A stray "can" or "if" elsewhere is not.
 */
export function claimsAction(sentence: string, state: ActionState = NO_ACTIONS): boolean {
  if (OWN_CLAIM.test(sentence)) return true;
  // Each claim runs from its subject to the next claim's subject, so "…recorded for $500, in
  // investments" keeps its destination, and in "your emergency contribution is recorded for
  // $500, and your investments contribution is recorded for $300" each claim keeps its own.
  const claims = [...sentence.matchAll(PASSIVE_CLAIM)].map((m) => {
    const before = sentence.slice(0, m.index);
    return { m, start: Math.max(before.lastIndexOf(','), before.lastIndexOf(';')) + 1 };
  });
  for (const [k, { m, start }] of claims.entries()) {
    const before = sentence.slice(0, m.index);
    const after = sentence.slice(m.index! + m[0].length);
    if (NEGATED_SUBJECT.test(before)) continue;
    if (CONDITION_BEFORE.test(before) || CONDITION_AFTER.test(after)) continue;
    const subject = sentence.slice(start, m.index);
    const end = Math.max(claims[k + 1]?.start ?? sentence.length, m.index! + m[0].length);
    // The claim's own words, with what leads into the first claim ("You sent $900, and it is
    // recorded"): destinations and amounts are read from all of it, never from other claims.
    const own = `${sentence.slice(0, claims[0].start)} ${sentence.slice(start, end)}`;
    const steps = claimedSteps(subject, own, state);
    const word = m[1].toLowerCase();
    if (/^(?:accepted|approved|added)/.test(word) && steps.length && steps.every((s) => s.accepted))
      continue;
    if (/^(?:recorded|reported|logged)/.test(word) && steps.length) {
      // Every amount in the claim, before or after "recorded" ("…recorded for $900"), must be
      // a contribution recorded on those steps; the person naming it proves nothing.
      // Read as typed quantities, so "900 dollars" and "nine hundred dollars" count; a bare
      // number in a recorded claim is treated as an amount too.
      const amounts = quantities(own)
        .filter((q) => q.unit === 'usd' || q.unit === 'none')
        .map((q) => Math.round(q.value * 100));
      // Each step the claim names must itself hold every amount it states: $500 recorded on
      // the emergency step does not make "$500 … in investments" true.
      if (
        steps.every((s) => s.contributions.length) &&
        steps.every((s) => amounts.every((c) => s.contributions.includes(c)))
      )
        continue;
    }
    return true;
  }
  return false;
}

const INABILITY =
  /\b(?:can(?:no|['’])t|can not|could(?:n['’]t| not)|unable to|not able to|(?:not |im)possible to|no way to|(?:do|does)n['’]t (?:have|know) enough\b[^.!?]{0,40}\bto)\b[^.!?]{0,60}?\b(?:calculate|compute|determine|estimate|project|predict|work out|figure out|pin down|say (?:exactly|when|how|what)|tell (?:you )?(?:exactly|when|how|what|a specific|the)|give (?:you )?(?:an? |the )?(?:exact|specific|precise|timeline|date|month|figure|number))\b/i;
/** A duration in words or figures ("about a year", "in 18 months", "a few months"). */
const DURATION =
  /\b(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|several|a few|a couple of|\d+(?:\.\d+)?)\s+(?:years?|months?|weeks?)\b/i;

/** A sentence saying the answer cannot be worked out ("I can't calculate a specific month"). */
export function claimsInability(sentence: string): boolean {
  return INABILITY.test(sentence);
}

/**
 * A model sentence that would contradict the app's own answer line: one that says the answer
 * cannot be worked out, or gives its own duration ("It could take about a year"). The answer
 * line is the only timeline in a reply that has one.
 */
export function contradictsAnswer(sentence: string): boolean {
  return claimsInability(sentence) || DURATION.test(sentence);
}

/** Units whose meaning depends on a category (dollars, percent, months, years, ages). */
const FINANCIAL_UNITS: readonly Unit[] = ['usd', 'percent', 'months', 'years', 'age'];
export const hasFinancialFigure = (sentence: string) =>
  quantities(sentence).some((q) => FINANCIAL_UNITS.includes(q.unit));
/**
 * Any number at all: a digit or a written number word ("eighty", "twelve", "a hundred"),
 * whatever word follows it. Used where model prose may carry no figures (OpenAI beta): the
 * unit is not guessed, so new slang ("eighty grand", "12 large") needs no new rule. "one" is
 * left out because it is mostly not a quantity ("one step", "no one").
 */
const NUMBER_WORD = new RegExp(
  `\\b(?:${[...Object.keys(SMALL).filter((w) => w !== 'one'), 'hundred', ...Object.keys(SCALE)].join('|')})\\b`,
  'i',
);
export const hasAnyNumber = (sentence: string) => /\d/.test(sentence) || NUMBER_WORD.test(sentence);

const multiset = (qs: Quantity[]) => qs.map((q) => `${q.text.trim()}|${q.unit}|${q.period}`).sort();

/**
 * Keeps whole sentences free of ungrounded quantities, extra questions and guarantee
 * claims. If the output's figures are ever not an exact subset of the input's, all model
 * prose is withheld rather than risk an altered number.
 */
export function boundProse(
  text: string,
  sources: Source[],
  adjustments: Set<ProseAdjustment>,
  // Unknown unless the caller passes the deterministic status, so claims are dropped by default.
  // `answered`: the app adds its own answer line for this question, so a model sentence that
  // says it cannot work the answer out, or gives its own duration, contradicts it and is dropped.
  // `figures: 'none'`: no financial figure in model prose at all, even a correct one, because a
  // right number can still be attributed to the wrong category (private-beta rule, OpenAI).
  options: {
    cashflow?: CashflowStatus;
    actions?: ActionState;
    answered?: boolean;
    figures?: 'grounded' | 'none';
  } = {},
): string {
  const cashflow = options.cashflow ?? 'incomplete';
  const actions = options.actions ?? NO_ACTIONS;
  const all = sentences(text);
  const ok = all.map((s) => {
    const p =
      options.figures === 'none' && hasAnyNumber(s.text)
        ? 'model_figure'
        : options.answered && contradictsAnswer(s.text)
          ? 'contradicts_answer'
          : problem(s.text, sources, cashflow, actions);
    if (p) adjustments.add(p);
    return p === null;
  });
  // A lead-in ("the order is usually:") whose following sentence was dropped, or that ends the
  // text, introduces nothing; it is dropped too rather than left hanging.
  const kept = all.filter((s, i) => {
    if (!ok[i]) return false;
    if (!/:\s*$/.test(s.text) || ok[i + 1]) return true;
    adjustments.add('dangling_lead_in');
    return false;
  });
  const output = kept
    .map((s) => s.text)
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
  // Invariant: re-reading the final text yields only original, grounded figures.
  const pool = multiset(quantities(text));
  const subset = multiset(quantities(output)).every((k) => {
    const i = pool.indexOf(k);
    if (i >= 0) pool.splice(i, 1);
    return i >= 0;
  });
  const verbatim = kept.every((s) => text.slice(s.start, s.start + s.text.length) === s.text);
  if (
    !subset ||
    !verbatim ||
    sentences(output).some((s) => problem(s.text, sources, cashflow, actions))
  ) {
    adjustments.add('invariant_failed');
    return '';
  }
  return output;
}

/**
 * Joins reply parts within the length limit by dropping trailing model sentences.
 * Deterministic parts and the question are never cut, so their figures stay exact.
 */
export function fitReply(
  parts: { text: string; trimmable: boolean }[],
  question: string,
  max = 1800,
): string {
  const segments = parts.map((p) => ({
    trimmable: p.trimmable,
    items: p.text ? sentences(p.text).map((s) => s.text.trim()) : [],
  }));
  const render = () =>
    [...segments.flatMap((s) => s.items), question]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  for (let i = segments.length - 1; i >= 0 && render().length > max; i--)
    while (segments[i].trimmable && segments[i].items.length && render().length > max)
      segments[i].items.pop();
  return render();
}
