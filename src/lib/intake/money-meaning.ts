import type { Fact, Field, IntakeRequest, IntakeState } from './contracts';
import { sentences, tokens } from './grounding';
import { BUCKET_WORDS } from './bucket-words';
import { askedField } from './questions';

/**
 * What each amount in a message means. This is the one place that reads a monetary expression
 * in its original words: its period, whether it is before or after tax, whether money moved,
 * whether it actually happened, and which bucket its clause names. Facts from the local matcher
 * and from Gemini, and conversational requests, are all checked here against the person's
 * message, never against a model's (possibly shortened) quote alone.
 *
 * Nothing here converts or computes. An amount whose meaning cannot be established is not
 * proposed; the person is asked instead.
 */

export interface MoneyExpression {
  cents: number;
  text: string;
  start: number;
  end: number;
  /**
   * 'unclear' when period words sit between this amount and the next and nothing else states
   * this amount's period: they may describe either, so neither reading is assumed.
   */
  period: 'month' | 'other' | 'unclear' | null;
  /** The period words as written ("a year"), for repeating back to the person. */
  periodText: string | null;
  /** 'unclear' as for period: tax words between two amounts are never discarded. */
  basis: 'gross' | 'net' | 'unclear' | null;
  /** The money-moving verb directly before the amount, if any. */
  verb: string | null;
  /** "I moved…", "we've put…": said in the first person. */
  firstPerson: boolean;
  /** A condition, or a question about this amount: not something that happened. */
  hypothetical: boolean;
  negated: boolean;
  /** A wish or target, not what is there today. */
  aspirational: boolean;
  /** The time-window or destination words that make "saved" a contribution. */
  movedInWindow: boolean;
  /** The amount's own clause. */
  clause: string;
}

const CLAUSE_END = /[,;:]|\s(?:and|but|while|so|because|though|although|plus)\s|\s[-–—]\s/i;
const CLAUSE_START = /;|\s(?:and|but|while|because|though|although|plus)\s/gi;
const NOT_AN_AMOUNT =
  /^\s*(?:-\s*)?(?:months?|years?|yrs?|kids?|children|child|dependents?|people|%)\b/i;

const PERIOD =
  /(?<!\b(?:in|within|for|after)\s)(?:\/\s*|\b(?:a|an|per|each|every)\s+(?:single\s+)?)(month|mo|mth|mnth|year|yr|annum|week|wk|day|quarter|fortnight|pay ?check|pay period)\b(?!\s+(?:ago|from|later|earlier))|\b(monthly|annual(?:ly)?|yearly|weekly|bi-?weekly|fortnightly|daily|quarterly|semi-?monthly)\b|\b(twice a month|every (?:two|2|other) weeks?)\b/gi;
const MONTHLY = /^(?:month|mo|mth|mnth|monthly)$/i;

const GROSS = /\bgross\b|\bbefore[- ]tax(?:es)?\b|\bpre[- ]?tax\b/i;
const NET = /\btake[- ]?home\b|\bbring[- ]?home\b|\bafter[- ]tax(?:es)?\b|\bnet\b|\bin[- ]hand\b/i;

const MOVED_VERB =
  /\b(moved|put|added|transferred|invested|contributed|deposited|saved|paid|sent|withdrew|spent|used|took out)\s+(?:in\s+)?(?:(?:another|an extra|about|around|roughly|over)\s+)*$/i;
const FIRST_PERSON = /\b(?:we|i)(?:['’]ve| have)?\s+(?:just\s+|already\s+)?$/i;
const MOVED_WINDOW =
  /\b(?:this|last)\s+(?:month|year|week)\b|\btoday\b|\byesterday\b|^\s*(?:in)?to\b/i;
const CONDITION =
  /\b(?:if|suppose|supposing|imagine|assuming|were to|would(?!\s+like)|could|might)\b|\bnext (?:month|year|week)\b/i;
const NEGATION =
  /(?:\bnot|\bnever|\bno|n['’]t|\bwithout|\brather than|\binstead of)\s+(?:[\w'’]+\s+){0,2}$/i;
/** A wish, or money still being moved: neither is what the balance is today. */
const WISH =
  /\b(?:want|wants|hope|plan|planning|aim|goal|target|need|needs|will|going to|would like|invest|investing|deposit|depositing|contribute|contributing|transfer|transferring|putting|moving|adding)\b/i;
const MONEY_OUT = /^(?:withdrew|spent|used|took out)$/;
const LOCAL_REPORT_VERB = /^(?:moved|put|saved|added|transferred|invested|contributed|deposited)$/;
const INCOME =
  /\b(?:income|salary|wages?|earn|earns|earning|make|makes|paid|take[- ]?home|bring[- ]?home)\b/i;

type Bucket = 'emergency' | 'investments';
/** Works for both field vocabularies: emergencySavings(Cents), eligibleInvestments(Cents). */
const bucketOf = (field: string): Bucket | null =>
  field.startsWith('emergencySavings')
    ? 'emergency'
    : field.startsWith('eligibleInvestments')
      ? 'investments'
      : null;

function periodIn(text: string, nearest: 'first' | 'last') {
  const found = [...text.matchAll(PERIOD)];
  const m = nearest === 'first' ? found[0] : found.at(-1);
  if (!m) return null;
  const word = m[1] ?? m[2] ?? m[3];
  return { kind: MONTHLY.test(word) ? ('month' as const) : ('other' as const), text: m[0] };
}

const CLAUSE_ENDS = new RegExp(CLAUSE_END.source, 'gi');

/**
 * The clauses after an amount's own clause that hold no amount of their own. Nothing else can
 * claim their period or tax words, so they still describe this amount, however many descriptive
 * words follow: "$9000, before taxes and deductions." and "$500, per week including groceries;".
 * The clause that leads into the next amount is that amount's own ("…a month, before tax it's
 * $10,000"), so it is never included.
 */
function trailingClauses(rest: string, stop: number, hasNext: boolean): string {
  if (stop < 0) return '';
  const tail = rest.slice(stop);
  if (!hasNext) return tail;
  const breaks = [...tail.matchAll(CLAUSE_ENDS)];
  return breaks.length > 1 ? tail.slice(0, breaks.at(-1)!.index) : '';
}

function lastClauseStart(text: string): number {
  let at = 0;
  for (const m of text.matchAll(CLAUSE_START)) at = m.index! + m[0].length;
  return at;
}

/** Every monetary expression in a message, however it is written ("$500", "500", "8.5k"). */
export function moneyExpressions(message: string): MoneyExpression[] {
  const parts = sentences(message);
  return parts.flatMap((s, sentenceIndex) => {
    const amounts = tokens(s.text).filter(
      (t) =>
        !t.percent &&
        !t.bareWord &&
        /\d/.test(s.text.slice(t.start, t.end)) &&
        (t.money ||
          (!NOT_AN_AMOUNT.test(s.text.slice(t.end)) &&
            !/\b(?:age|aged)\s*$|\bretire\s+(?:at|by)\s*$/i.test(s.text.slice(0, t.start)))),
    );
    // A qualifier-only follow-up still describes the preceding figure. Keep it even when
    // that figure already says "monthly" or "take-home": the contradiction needs review.
    let followup = '';
    for (const next of parts.slice(sentenceIndex + 1)) {
      if (tokens(next.text).length) break;
      const qualifier = next.text.trim().replace(/[.!?]+$/, '');
      const refersBack = /^(?:that|this|it|those|these)(?:['’]s|\s+(?:is|are|was|were))\b/i.test(
        qualifier,
      );
      const qualifierOnly =
        periodIn(qualifier, 'first')?.text.toLowerCase() === qualifier.toLowerCase() ||
        /^(?:before[- ]tax(?:es)?|after[- ]tax(?:es)?|pre[- ]?tax|gross|net)\b/i.test(qualifier);
      if (!refersBack && !qualifierOnly) break;
      followup += ` ${next.text}`;
    }
    const trimmed = s.text.trimEnd();
    let consumed = 0;
    return amounts.map((t, i): MoneyExpression => {
      const next = amounts[i + 1]?.start ?? s.text.length;
      const rest = s.text.slice(t.end, next);
      const stop = rest.search(CLAUSE_END);
      const after = stop < 0 ? rest : rest.slice(0, stop);
      const trailing = trailingClauses(rest, stop, i + 1 < amounts.length);
      // The words between this amount's clauses and the next amount. They lead into the next
      // amount, but may equally describe this one ("$9000, before taxes of $2000").
      const between = rest.slice(after.length + trailing.length);
      const lead = s.text.slice(consumed, t.start);
      const before = lead.slice(lastClauseStart(lead));
      consumed = t.end + after.length + trailing.length;

      // The amount's own words first; a period that only the trailing clauses state still
      // counts, and two different periods for one amount are never read as monthly.
      const periods = [periodIn(after, 'first') ?? periodIn(before, 'last')]
        .concat([...`${trailing} ${followup}`.matchAll(PERIOD)].map((m) => periodIn(m[0], 'first')))
        .filter((p) => p !== null);
      const period: { kind: MoneyExpression['period']; text: string | null } | null =
        amounts.length > 1 && periodIn(followup, 'first')
          ? { kind: 'unclear', text: null }
          : (periods.find((p) => p.kind === 'other') ??
            periods[0] ??
            (periodIn(between, 'first') ? { kind: 'unclear', text: null } : null));
      const own = `${before} ${after} ${trailing} ${followup}`;
      // Sentence-wide take-home words count only for a sentence's lone amount; with two
      // amounts they may belong to the other one ("$9000, which is $7000 after tax").
      // "That" cannot establish which of several preceding amounts has this basis/period.
      const basis: MoneyExpression['basis'] =
        amounts.length > 1 && (GROSS.test(followup) || NET.test(followup))
          ? 'unclear'
          : GROSS.test(own)
            ? 'gross'
            : NET.test(own) || (amounts.length === 1 && NET.test(s.text) && !GROSS.test(s.text))
              ? 'net'
              : GROSS.test(between) || NET.test(between)
                ? 'unclear'
                : null;
      const verb = MOVED_VERB.exec(before);
      const prefix = s.text.slice(0, t.start);
      const beforeVerb = verb ? before.slice(0, verb.index) : '';
      const endsSentence = t.end + after.length >= trimmed.length;
      return {
        cents: Math.round(t.value * 100),
        text: s.text.slice(t.start, t.end),
        start: s.start + t.start,
        end: s.start + t.end,
        period: period?.kind ?? null,
        periodText: period?.text ?? null,
        basis,
        verb: verb ? verb[1].toLowerCase() : null,
        firstPerson: FIRST_PERSON.test(beforeVerb),
        hypothetical:
          CONDITION.test(prefix) ||
          CONDITION.test(after) ||
          (endsSentence && trimmed.endsWith('?')),
        negated: NEGATION.test(before),
        aspirational: WISH.test(before),
        movedInWindow: MOVED_WINDOW.test(after),
        clause: `${before}${s.text.slice(t.start, t.end)}${after}`,
      };
    });
  });
}

const flat = (t: string) => t.replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"');

/** Expressions lying wholly inside a quote, at every place the quote occurs in the message. */
function expressionsInQuote(message: string, quote: string): MoneyExpression[] {
  if (!quote.trim()) return [];
  const text = flat(message);
  const needle = flat(quote);
  const all = moneyExpressions(message);
  const out: MoneyExpression[] = [];
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1))
    for (const e of all)
      if (e.start >= at && e.end <= at + needle.length && !out.includes(e)) out.push(e);
  return out;
}

/** A complete dollar token as written, or null ("$5" from "$500" is not one). */
export function numericToken(value: string): number | undefined {
  const v = value.trim().replace(/^\$/, '').replaceAll(',', '');
  if (!/^\d+(?:\.\d{1,2})?[kKmM]?$/.test(v)) return;
  const scale = /k$/i.test(v) ? 1000 : /m$/i.test(v) ? 1000000 : 1;
  const n = Number(v.replace(/[km]$/i, '')) * scale;
  return Number.isFinite(n) && n >= 0 && n <= 100000000 ? n : undefined;
}

/** Everything that changes what an amount means. Two readings that differ here conflict. */
const meaning = (e: MoneyExpression) =>
  [
    e.period,
    e.basis,
    isContribution(e),
    e.hypothetical,
    e.negated,
    e.aspirational,
    BUCKET_WORDS.emergency.test(e.clause),
    BUCKET_WORDS.investments.test(e.clause),
  ].join('|');

/** One reading, or 'ambiguous' when the same amount is said with conflicting meanings. */
function oneReading(pool: MoneyExpression[]): MoneyExpression | 'ambiguous' | null {
  if (!pool.length) return null;
  return pool.every((e) => meaning(e) === meaning(pool[0])) ? pool[0] : 'ambiguous';
}

/**
 * The one occurrence a fact refers to: its amount, inside its quote, preferring the clause that
 * names the fact's own bucket. "I invested $500. Our emergency savings are $500" has two $500s
 * with different meanings; each fact is judged by its own, however short its quote. When the
 * quote cannot tell which occurrence it means and they mean different things ("bills are $500 a
 * month and groceries are $500 a week", quoted as "$500"), it is 'ambiguous': never a guess.
 */
export function locateFact(
  message: string,
  field: string,
  cents: number,
  evidence: string,
): MoneyExpression | 'ambiguous' | null {
  const candidates = expressionsInQuote(message, evidence).filter((e) => e.cents === cents);
  const bucket = bucketOf(field);
  if (bucket) {
    const named = candidates.filter((e) => BUCKET_WORDS[bucket].test(e.clause));
    if (named.length) return oneReading(named);
  }
  // The same amount said with different meanings stays ambiguous whatever the quote names
  // ("groceries are $500 a week and bills are $500 a month", quoted as "$500"), as before.
  const reading = oneReading(candidates);
  if (reading === 'ambiguous') return reading;
  // Among occurrences that mean the same thing, a monthly category is the one whose own clause
  // names it, however wide the quote ("Groceries are $800 a month, and our electricity bill is
  // $800 a month" quoted whole for both notes). Two occurrences that both name it are
  // ambiguous, never the first by default (Codex PR #62 review).
  const words = FIELD_WORDS[field as Field];
  if (words && candidates.length > 1) {
    const named = candidates.filter((e) => names(e.clause, words));
    if (named.length === 1) return named[0];
    if (named.length > 1) return 'ambiguous';
  }
  return reading;
}

/** The amount a request quotes: the single expression in its quote, money moved first. */
export function requestExpression(
  message: string,
  evidence: string | undefined,
): MoneyExpression | null {
  if (!evidence) return null;
  const inQuote = expressionsInQuote(message, evidence);
  const distinct = new Set(inQuote.map((e) => e.cents));
  if (distinct.size !== 1) return null;
  const one = oneReading(inQuote);
  if (one !== 'ambiguous') return one;
  // A report quotes the money that moved: usable only when exactly one occurrence says so.
  const moved = inQuote.filter((e) => e.verb && !e.hypothetical && !e.negated);
  return moved.length === 1 ? moved[0] : null;
}

/** Money put into a bucket. "Saved" needs a window or destination: "we've saved $15k" is a total. */
export function isContribution(e: MoneyExpression): boolean {
  return e.verb !== null && (e.verb !== 'saved' || e.movedInWindow);
}

/** Something the person says happened, with an amount and a verb of moving money. */
export function isReportable(e: MoneyExpression): boolean {
  return e.verb !== null && !MONEY_OUT.test(e.verb) && !e.hypothetical && !e.negated;
}

/**
 * Every first-person report the local parser may read (money the person says they put in), each
 * with its own sentence, so a destination is only ever read from the sentence its amount is in.
 */
export function localReports(
  message: string,
): (MoneyExpression & { sentence: { text: string; start: number } })[] {
  const all = sentences(message);
  return moneyExpressions(message)
    .filter((e) => e.verb !== null && e.firstPerson && LOCAL_REPORT_VERB.test(e.verb))
    .map((e) => ({
      ...e,
      sentence: all.find((s) => e.start >= s.start && e.end <= s.start + s.text.length) ?? {
        text: message,
        start: 0,
      },
    }));
}

/** The first-person report the local parser may read: money the person says they put in. */
export function localReport(message: string): MoneyExpression | undefined {
  return localReports(message)[0];
}

export type FactProblem =
  | 'amount_not_found'
  | 'not_actual'
  | 'contribution'
  | 'flow_as_balance'
  | 'wrong_bucket'
  | 'non_monthly'
  | 'unclear_period'
  | 'gross_income'
  | 'unclear_basis'
  | 'ambiguous'
  /** A balance proposed as emergency cash whose own words do not say it is for emergencies. */
  | 'unclear_bucket'
  /**
   * A bare amount, answering a question about each month, proposed as a balance: it may be the
   * monthly contribution or the balance, so it is asked about (PR #65 architectural correction).
   */
  | 'flow_or_balance'
  /** A total ("$4,000 a month in total") proposed as one spending category. */
  | 'total_not_component'
  /** A monthly amount whose own words do not name this category (dropped, never guessed). */
  | 'wrong_category'
  /** An expense the person points back at, already recorded under another category. */
  | 'already_recorded'
  /**
   * Other bills described as a debt payment while a debt payment is already on record: it may be
   * that same obligation or another one, so the person says which (never matched by amount).
   */
  | 'known_debt_payment';

/** The spending categories that are parts of a total, never the total itself. */
const COMPONENT_FIELDS: readonly string[] = [
  'monthlyEssentialsCents',
  'monthlyCommittedCents',
  'monthlyDiningEntertainmentCents',
  'monthlyDiscretionaryTravelCents',
];
/** Emergency words, plus the plural ("set aside for emergencies"), for judging a balance. */
const FOR_EMERGENCIES = new RegExp(`${BUCKET_WORDS.emergency.source}|\\bemergencies\\b`, 'i');
const TOTAL = /\b(?:in total|total|totals|altogether|all together|all[- ]in|overall|everything)\b/i;
const CATEGORY =
  /\b(?:essentials?|necessit\w*|basics|needs|rent|grocer\w*|utilit\w*|bills?|must[- ]pays?|dining|eat\w* out|restaurants?|meals?|fun|entertainment|travel\w*|vacations?|holidays?|trips?)\b/i;
/**
 * The words that name each monthly category: CATEGORY split by field, plus a few everyday names
 * for the same things, and the words for money set aside. A monthly amount must be named by its
 * own field's words, or be the lone answer to a question about that category (Codex technical
 * audit, P1): "Our groceries are $800" is necessities, never bills, fun or savings.
 */
const FIELD_WORDS: Partial<Record<Field, RegExp>> = {
  monthlyEssentialsCents:
    /\b(?:essentials?|necessit\w*|basics|needs|rent|grocer\w*|utilit\w*|housing|food)\b/i,
  monthlyCommittedCents:
    /\b(?:bills?|must[- ]pays?|commitments?|(?:debt|loan|car|minimum) payments?|subscriptions?|insurance)\b/i,
  monthlyDiningEntertainmentCents:
    /\b(?:dining|eat\w* out|restaurants?|meals?|fun|entertainment|takeout|going out)\b/i,
  monthlyDiscretionaryTravelCents: /\b(?:travel\w*|vacations?|holidays?|trips?)\b/i,
  monthlySavingsCents:
    /\b(?:sav(?:e|es|ed|ing|ings)|set(?:ting)? aside|put (?:aside|away)|invest\w*|contribut\w*)\b/i,
};

/**
 * The figures an amount's own clause names (PR #65), for reading volunteered amounts: emergency
 * cash or investments first (a balance named as one is never a monthly flow), then take-home pay
 * and each monthly category by its own words. Negated mentions do not count. Whether the amount
 * can be used as that figure is still judged by `factProblem`.
 */
export function fieldsNamed(clause: string): Field[] {
  const own = clause.replace(INCLUDED, ' ');
  if (names(own, FOR_EMERGENCIES)) return ['emergencySavingsCents'];
  if (names(own, BUCKET_WORDS.investments)) return ['eligibleInvestmentsCents'];
  const monthly = (Object.keys(FIELD_WORDS) as Field[]).filter((f) => names(own, FIELD_WORDS[f]!));
  return [...(names(own, NET) ? (['monthlyIncomeCents'] as Field[]) : []), ...monthly];
}

/**
 * "Groceries and eating out come to $800": one amount for several categories named together
 * before it. Its clause starts after "and", so the words leading to the amount are read back to
 * the last comma, sentence or amount, and only when a linking verb leads to the amount.
 */
function namesSeveral(message: string, e: MoneyExpression): boolean {
  const before = message.slice(0, e.start);
  const previous = moneyExpressions(message)
    .filter((x) => x.end <= e.start)
    .reduce((end, x) => Math.max(end, x.end), 0);
  const boundary = Math.max(
    previous,
    ...[/[,;]/g, /[.!?]\s/g].flatMap((re) => {
      const all = [...before.matchAll(re)];
      return all.length ? [all.at(-1)!.index + 1] : [];
    }),
  );
  const lead = before.slice(boundary);
  if (
    !/\b(?:are|is|come|comes|came|cost|costs|total|totals|run|runs|add up|adds up)\b[^$]*$/i.test(
      lead,
    )
  )
    return false;
  return COMPONENT_FIELDS.filter((f) => names(lead, FIELD_WORDS[f as Field]!)).length > 1;
}

/**
 * The question the person is answering: only the question sentences of the advisor's last turn.
 * A category named in its other sentences ("Your necessities are already on record. How much
 * would you like to set aside each month?") was not asked about (Codex PR #62 review).
 */
function focusedQuestion(input: Conversation): string {
  const asked = input.history.filter((t) => t.role === 'model').at(-1)?.text ?? '';
  return sentences(asked)
    .map((s) => s.text.trim())
    .filter((s) => s.endsWith('?'))
    .join(' ');
}

/**
 * Whether this lone amount answers the advisor's question about `field` (PR #65 architectural
 * correction). When the last question was one of the app's templates, only the field that
 * template selected inherits the amount: "$300." answering the optional-travel question is
 * travel, never savings, though both are "set aside". Only an older or free-text question,
 * which selects no field, is still read by its words.
 */
function answersQuestionAbout(input: Conversation, field: Field, words: RegExp): boolean {
  if (moneyExpressions(input.message).length !== 1) return false;
  const selected = askedField(input);
  return selected ? selected === field : words.test(focusedQuestion(input));
}

/**
 * Whether an amount's clause names a monthly category other than `field` (not counting what a
 * total includes). The person's own words outrank the question: "Our electricity bill is $800 a
 * month", answering a savings question, is a bill, never savings (Codex PR #62 review).
 */
function namesAnotherCategory(clause: string, field: Field): boolean {
  const own = clause.replace(INCLUDED, ' ');
  return Object.entries(FIELD_WORDS).some(([f, words]) => f !== field && names(own, words!));
}
/**
 * What a total includes ("…including rent and groceries", "…including bills is"): up to six
 * words after the inclusion word, stopping at the verb that leads to the amount. Categories
 * named only here describe the total's contents, not the amount itself (Codex PR #55 P2).
 */
const INCLUDES = /\b(?:including|includes|included|incl\.?|such as|covering)\b/i;
const INCLUDED =
  /\b(?:including|includes|included|incl\.?|such as|covering)\b(?:\s+(?!(?:is|are|was|were|comes?|came|totals?)\b)[\w'’&-]+,?){0,6}/gi;
/**
 * Money earmarked for a home. "Home" or "house" directly naming an emergency fund ("our house
 * emergency fund") describes the emergency money, not an earmark.
 */
const HOME_EARMARK = new RegExp(
  `(?:${BUCKET_WORDS.home.source})(?!\\s+(?:${BUCKET_WORDS.emergency.source}))`,
  'gi',
);

/**
 * Whether the words name it positively somewhere in the clause. A mention right after a
 * negation ("not emergency savings", "never for the house") is no evidence for it (Codex PR #55
 * P1); the same negation rule the amounts themselves use.
 */
function names(clause: string, words: RegExp): boolean {
  const all = new RegExp(words.source, words.flags.includes('g') ? words.flags : `${words.flags}g`);
  return [...clause.matchAll(all)].some((m) => !NEGATION.test(clause.slice(0, m.index)));
}

/**
 * Whether an amount's clause positively names it as emergency money or as money for a home.
 * Negated mentions ("rather than a down payment", "not for emergencies") are no evidence, and
 * "our house emergency fund" is emergency money. Shared with the home-goal reader (Codex PR #57).
 */
export function designates(clause: string, bucket: 'home' | 'emergency'): boolean {
  return names(clause, bucket === 'home' ? HOME_EARMARK : FOR_EMERGENCIES);
}

type Conversation = Pick<IntakeRequest, 'message' | 'history'> & { state?: IntakeState };

/**
 * Whether the message corrects something already said ("Actually, it's $15,000"): its amount
 * belongs to the earlier figure, never to the question just asked (PR #65).
 */
export const isCorrection = (message: string) => CORRECTING.test(message);

/** Words that mark a message as correcting something already said. */
const CORRECTING =
  /\b(?:actually|correction|sorry|i meant|update|instead|rather|changed|went (?:up|down)|is now|now)\b/i;

/**
 * Any mention of tax or deductions. The correction rule assumes take-home pay only when the
 * message says nothing about tax at all: whatever the tax words describe, the basis is then the
 * person's to state ("…$9000, before taxes of $2000", "$9000. That's before tax.").
 */
const TAX_TALK = /\btax|\bdeduct|\bwithh[eo]ld|\bgross\b/i;

/**
 * What the question the person is answering already established. A template question
 * establishes exactly its field: a monthly figure's question supplies the month, the take-home
 * question the after-tax basis, the emergency question the designation, and nothing else
 * (PR #65 architectural correction). An older or free-text question is read by its words, but
 * one about each month never designates a balance.
 */
function askedFor(input: Conversation) {
  const selected = askedField(input);
  const lone = moneyExpressions(input.message).length === 1;
  const asked = input.history.filter((t) => t.role === 'model').at(-1)?.text ?? '';
  const monthly = selected
    ? selected.startsWith('monthly')
    : /\beach month\b|\bper month\b|\ba month\b|\bmonthly\b/i.test(asked);
  return {
    monthly,
    // A lone amount answering "how much cash is set aside just for emergencies?" is for them.
    // Only a question asks: emergencies named in another sentence are not (Codex PR #62).
    emergency:
      lone &&
      (selected
        ? selected === 'emergencySavingsCents'
        : FOR_EMERGENCIES.test(focusedQuestion(input)) && !monthly),
    // Only a lone amount can be the answer to "what do you take home?".
    net:
      lone &&
      !TAX_TALK.test(input.message) &&
      (selected ? selected === 'monthlyIncomeCents' : NET.test(asked)),
  };
}

function periodProblem(input: Conversation, e: MoneyExpression): FactProblem | null {
  if (e.period === 'other') return 'non_monthly';
  if (e.period === 'unclear') return 'unclear_period';
  if (e.period === 'month') return null;
  // Do not supply monthly units from the question when an unassociated sentence says
  // otherwise ("$500. Weekly."). Explicit periods on other amounts remain independent.
  if ([...input.message.matchAll(PERIOD)].some((m) => periodIn(m[0], 'first')?.kind === 'other'))
    return 'unclear_period';
  const all = moneyExpressions(input.message);
  // A message with no other period reads as monthly when it states months elsewhere, or
  // answers a question asked about each month.
  if (all.some((x) => x.period === 'other')) return 'unclear_period';
  return all.some((x) => x.period === 'month') || askedFor(input).monthly ? null : 'unclear_period';
}

/**
 * "Actually my monthly income is $9000" corrects the take-home figure already on record: it
 * replaces that figure, so it carries its after-tax basis. Only a correction does, only of a
 * monthly amount, and never when gross or pre-tax words appear (those are refused above).
 */
function correctsTakeHome(input: Conversation, e: MoneyExpression): boolean {
  const onRecord = input.state?.facts.some(
    (f) => f.field === 'monthlyIncomeCents' && !['discarded', 'superseded'].includes(f.status),
  );
  // It must restate the income itself ("my monthly income is…"); "we make $9,000 now" does not.
  return (
    Boolean(onRecord) &&
    !TAX_TALK.test(input.message) &&
    e.period === 'month' &&
    /\bincome\b/i.test(e.clause) &&
    CORRECTING.test(input.message)
  );
}

function basisProblem(input: Conversation, e: MoneyExpression): FactProblem | null {
  if (e.basis === 'gross') return 'gross_income';
  if (e.basis === 'unclear') return 'unclear_basis';
  return e.basis === 'net' || askedFor(input).net || correctsTakeHome(input, e)
    ? null
    : 'unclear_basis';
}

/** A short correction of the amount just given ("Actually, it's $15,000", "Sorry, $13,000"). */
const SHORT_CORRECTION = /\b(?:actually|correction|sorry|i meant|make that|my mistake|oops)\b/i;
/**
 * Words that say what an amount is for: such a message is judged by its own words instead, and
 * never inherits the previous field. It includes every monthly category's own words (the shared
 * CATEGORY and FIELD_WORDS vocabulary), so "Actually, groceries are $800 a month" is never a
 * correction of the income just given (Codex re-review of PR #62).
 */
const NAMES_A_FIELD = new RegExp(
  [
    BUCKET_WORDS.emergency.source,
    BUCKET_WORDS.investments.source,
    BUCKET_WORDS.home.source,
    String.raw`\bemergencies\b`,
    String.raw`\b(?:savings?|saved|debts?|loans?|owe|spend\w*|bills?|expenses?|target|goal)\b`,
    CATEGORY.source,
    ...Object.values(FIELD_WORDS).map((words) => words!.source),
  ]
    .concat([INCOME.source, TOTAL.source])
    .join('|'),
  'i',
);

export type CorrectionTarget =
  | { kind: 'field'; field: Field; previousCents: number; status: Fact['status'] }
  | { kind: 'several' };

/**
 * What "Actually, it's $15,000" corrects (P1b). The message must be a correction with one
 * amount, said as fact, and name nothing else; the person's previous message must have noted
 * exactly one amount (pending or since confirmed). With several, the person is asked which one;
 * with none, this is not a correction of a noted amount. The field is never guessed.
 */
export function correctionTarget(input: Conversation): CorrectionTarget | null {
  const all = moneyExpressions(input.message);
  if (all.length !== 1 || !SHORT_CORRECTION.test(input.message)) return null;
  const [e] = all;
  if (e.negated || e.hypothetical || e.aspirational || isContribution(e) || e.period === 'other')
    return null;
  if (NAMES_A_FIELD.test(input.message)) return null;
  const previous = flat(input.history.filter((t) => t.role === 'user').at(-1)?.text ?? '');
  if (!previous) return null;
  const said = (evidence: string) => previous.includes(flat(evidence));
  const facts = (input.state?.facts ?? []).filter(
    (f) =>
      f.field.endsWith('Cents') &&
      typeof f.value === 'number' &&
      ['proposed', 'estimated', 'confirmed'].includes(f.status) &&
      said(f.evidence),
  );
  const goals = (input.state?.goals ?? []).filter(
    (g) =>
      g.targetCents !== null && !['discarded', 'superseded'].includes(g.status) && said(g.evidence),
  );
  const fields = new Set(facts.map((f) => f.field));
  if (!fields.size && !goals.length) return null;
  if (fields.size !== 1 || goals.length) return { kind: 'several' };
  // The pending note when there is one, else the confirmed value it would change.
  const fact = facts.find((f) => f.status !== 'confirmed') ?? facts[0];
  return {
    kind: 'field',
    field: fact.field,
    previousCents: fact.value as number,
    status: fact.status,
  };
}

/** Whether this amount is the correction of `field` just noted (see correctionTarget). */
function corrects(input: Conversation, field: Field): boolean {
  const target = correctionTarget(input);
  return target?.kind === 'field' && target.field === field;
}

/** The words that name an expense, across every monthly category (for matching references). */
const EXPENSE_NOUNS = new RegExp(
  [CATEGORY.source, ...COMPONENT_FIELDS.map((f) => FIELD_WORDS[f as Field]!.source)].join('|'),
  'gi',
);
/** Singular and lowercase, so "that same bill" matches "other bills". */
const expenseNouns = (text: string) =>
  new Set([...flat(text).matchAll(EXPENSE_NOUNS)].map((m) => m[0].toLowerCase().replace(/s$/, '')));
/** "That same rent bill", "the bill I mentioned": a pointer back, not a new expense. */
const SAME_EXPENSE =
  /\bsame\b|\b(?:i|we)\s+(?:already\s+)?(?:mentioned|told you(?:\s+about)?|said|noted)\b|\b(?:mentioned|from)\s+(?:earlier|before|above)\b/i;
/** A demonstrative directly before an expense word ("that rent bill", "this bill"). */
const POINTS_AT = /\b(?:that|this|those|these)\s+(?:[\w'’-]+\s+)?$/i;
/** Words that make the amount another expense, whatever it shares with an earlier one. */
const ANOTHER_EXPENSE =
  /\b(?:also|another|additional|in addition|as well|extra|on top|separate(?:ly)?|different|second|new)\b/i;

/**
 * Whether this amount's clause points back at an expense already on record under another
 * additive category (Codex PR #62 review). "$800 a month is what we pay for that same rent bill",
 * after rent was confirmed as necessities, is that rent bill again: it is never also other bills.
 * The clause must refer back ("same", "that rent bill", "I mentioned") and share an expense word
 * with the recorded note's own evidence. Equal amounts alone prove nothing: "our electricity bill
 * is $800" after an $800 rent bill is a second expense.
 */
function recordedElsewhere(input: Conversation, field: Field, e: MoneyExpression): boolean {
  if (ANOTHER_EXPENSE.test(e.clause)) return false;
  const nouns = expenseNouns(e.clause);
  if (!nouns.size) return false;
  const pointsBack =
    SAME_EXPENSE.test(e.clause) ||
    [...flat(e.clause).matchAll(EXPENSE_NOUNS)].some((m) =>
      POINTS_AT.test(flat(e.clause).slice(0, m.index)),
    );
  if (!pointsBack) return false;
  return (input.state?.facts ?? []).some(
    (f) =>
      f.field !== field &&
      ADDITIVE_FIELDS.includes(f.field) &&
      !['discarded', 'superseded'].includes(f.status) &&
      [...expenseNouns(f.evidence)].some((n) => nouns.has(n)),
  );
}

/** Whether a debt payment is on record, waiting for review or confirmed. */
function debtPaymentOnRecord(input: Conversation): boolean {
  return (input.state?.facts ?? []).some(
    (f) =>
      f.field === 'monthlyDebtPaymentCents' &&
      typeof f.value === 'number' &&
      !['discarded', 'superseded'].includes(f.status),
  );
}

/** The first occurrence of an ambiguous amount, to quote back in the question. */
const ambiguousExpression = (message: string, amount: number) =>
  moneyExpressions(message).find((x) => x.cents === Math.round(amount * 100)) ?? null;

/**
 * Why this amount cannot be this field, or null when its words support it. Every monetary
 * proposal, whoever made it, passes here. The field's own rules give the specific reason first
 * (a withdrawn note says why); whatever they admit must then meet the evidence contract
 * (`evidenceProblem`).
 */
export function factProblem(
  input: Conversation,
  field: Field,
  amount: number,
  evidence: string,
): { problem: FactProblem | null; expression: MoneyExpression | null } {
  const judged = fieldProblem(input, field, amount, evidence);
  if (judged.problem || !judged.expression) return judged;
  return evidenceProblem(input, field, judged.expression)
    ? { problem: 'wrong_category', expression: judged.expression }
    : judged;
}

/** The field's own rules: its period, basis, bucket and category, in the person's words. */
function fieldProblem(
  input: Conversation,
  field: Field,
  amount: number,
  evidence: string,
): { problem: FactProblem | null; expression: MoneyExpression | null } {
  const located = locateFact(input.message, field, Math.round(amount * 100), evidence);
  const e = located === 'ambiguous' ? ambiguousExpression(input.message, amount) : located;
  const result = (problem: FactProblem | null) => ({ problem, expression: e });
  if (located === 'ambiguous') return result('ambiguous');
  if (!e) return result('amount_not_found');
  // Retirement spending is about the future by nature; everything else must be stated as fact.
  if (e.negated || (e.hypothetical && field !== 'monthlyRetirementSpendingCents'))
    return result('not_actual');
  const bucket = bucketOf(field);
  if (bucket) {
    if (isContribution(e)) return result('contribution');
    if (e.aspirational) return result('not_actual');
    // Period words that may belong to the next amount do not make a balance a flow.
    if (e.period === 'month' || e.period === 'other') return result('flow_as_balance');
    const other: Bucket = bucket === 'emergency' ? 'investments' : 'emergency';
    const own = names(e.clause, bucket === 'emergency' ? FOR_EMERGENCIES : BUCKET_WORDS[bucket]);
    // A bare amount answering a question about putting money aside each month ("How much do
    // you set aside for emergencies each month?" → "$500.") is never a balance by inheritance:
    // it may be the contribution, so it is asked about. The person's own words still decide.
    // A template selects this only for the monthly set-aside; any other monthly template keeps
    // the designation question below (PR #65 architectural correction).
    const selected = askedField(input);
    const askedMonthlySaving = selected
      ? selected === 'monthlySavingsCents'
      : askedFor(input).monthly;
    if (e.period === null && !own && askedMonthlySaving && !corrects(input, field))
      return result('flow_or_balance');
    // Money earmarked for a home is never emergency cash or eligible investments, whatever
    // account holds it ("$20,000 in investments earmarked for a home"), Codex PR #55 P1.
    if (names(e.clause, HOME_EARMARK)) return result('wrong_bucket');
    // Money named only for another bucket is not this bucket's.
    if (!own && names(e.clause, other === 'emergency' ? FOR_EMERGENCIES : BUCKET_WORDS[other]))
      return result('wrong_bucket');
    // Emergency cash is designated money: unnamed savings ("$20,000 saved") are asked about,
    // never assumed to be the reserve (private live test, 2026-11-15).
    // A short correction of the emergency amount just noted keeps that designation (P1b).
    if (bucket === 'emergency' && !own && !askedFor(input).emergency && !corrects(input, field))
      return result('unclear_bucket');
    // Eligible investments are designated money too: "$20,000 saved" is asked about, never
    // assumed to be invested (Codex technical audit, P1).
    if (
      bucket === 'investments' &&
      !own &&
      !answersQuestionAbout(input, 'eligibleInvestmentsCents', BUCKET_WORDS.investments) &&
      !corrects(input, field)
    )
      return result('unclear_bucket');
    return result(null);
  }
  // A debt balance is what is owed now: a monthly or yearly amount is a payment, never the debt.
  if (field === 'debtCents' && (e.period === 'month' || e.period === 'other'))
    return result('flow_as_balance');
  // Money put toward retirement is saving, never the spending retirement should cover.
  if (field === 'monthlyRetirementSpendingCents' && isContribution(e))
    return result('contribution');
  if (field.startsWith('monthly')) {
    if (e.period !== 'month' && isContribution(e)) return result('contribution');
    // A total is not one of its parts; the engine needs the breakdown, so it is asked for.
    // The category must name the amount itself: one listed only as something a total includes
    // does not ("total household spending is $6,000 including rent"), Codex PR #55 P2.
    if (
      COMPONENT_FIELDS.includes(field) &&
      (TOTAL.test(e.clause) || INCLUDES.test(e.clause)) &&
      !CATEGORY.test(e.clause.replace(INCLUDED, ' '))
    )
      return result('total_not_component');
    // Each monthly category needs its own words: one grocery bill is never also "other bills",
    // fun or savings. A short correction of the amount just noted keeps its field (P1b).
    // A question lends its category only when the answer names no other one (Codex PR #62).
    const words = FIELD_WORDS[field];
    if (
      words &&
      !names(e.clause, words) &&
      !(answersQuestionAbout(input, field, words) && !namesAnotherCategory(e.clause, field)) &&
      !corrects(input, field)
    )
      return result('wrong_category');
    // The same expense already on record under another category is never counted twice.
    if (recordedElsewhere(input, field, e)) return result('already_recorded');
    // A debt payment on record is never also other bills by the same words (Codex review of
    // 88b269f): "my car loan payment is $450 a month" after the debt payment was noted may be
    // that payment again or another one, so the person says which. The amount decides nothing:
    // a $450 bill that is not described as a debt payment is still other bills.
    if (
      field === 'monthlyCommittedCents' &&
      debtPaymentOnRecord(input) &&
      !corrects(input, field) &&
      describedFields(input.message, e).includes('monthlyDebtPaymentCents')
    )
      return result('known_debt_payment');
    // One amount for several categories together is never one of them.
    if (COMPONENT_FIELDS.includes(field) && namesSeveral(input.message, e))
      return result('wrong_category');
    // A repayment ("I pay $300 toward my car loan") is monthly only when its own words say so
    // or it answers the question about that payment: it is asked about, never assumed (PR #65).
    if (
      field === 'monthlyDebtPaymentCents' &&
      e.period === null &&
      !corrects(input, field) &&
      askedField(input) !== field
    )
      return result('unclear_period');
    // A short correction of the monthly amount just noted is that same monthly amount (P1b).
    const period = e.period === null && corrects(input, field) ? null : periodProblem(input, e);
    if (period) return result(period);
    if (field === 'monthlyIncomeCents')
      return result(e.basis === null && corrects(input, field) ? null : basisProblem(input, e));
  }
  return result(null);
}

/**
 * The words that describe an amount as each monetary field. A word that is part of a longer name
 * for another field does not count: a "loan payment" is a payment, not a loan; a "retirement
 * account" holds savings, it is not spending in retirement.
 */
const DESCRIBES: Partial<Record<Field, RegExp>> = {
  ...FIELD_WORDS,
  monthlyIncomeCents: new RegExp(
    `${INCOME.source.replace('|paid', '')}|\\b(?:get|gets|getting|got|am|are|is|be|being)\\s+paid\\b|${NET.source}`,
    'i',
  ),
  emergencySavingsCents: FOR_EMERGENCIES,
  eligibleInvestmentsCents: BUCKET_WORDS.investments,
  debtCents:
    /\b(?:(?:debts?|loans?|credit[- ]cards?|cards?|mortgages?)(?!\s+payments?\b)|owe[sd]?|owing|borrow\w*)\b/i,
  monthlyRetirementSpendingCents:
    /\b(?:retir(?:e|ed|ing|ement)\b(?!\s+(?:accounts?|savings|funds?|plans?|contributions?|portfolios?)\b)|work optional)/i,
};

/**
 * Words about other money that frame an amount without describing it: "After my loan payment,
 * my take-home income is $8,500" is income, not a payment. Up to four words after the framing
 * word, never across a comma; "after tax" is the amount's basis and "after retiring" its time.
 */
const FRAMING =
  /\b(?:after|before|besides|excluding|apart from|other than|not counting|separate from|on top of|in addition to)\b(?!\s+(?:tax(?:es)?|retir))(?:\s+[\w'’&-]+){0,4}/gi;

/** Words of paying or repaying something. */
const PAYING =
  /\b(?:pay(?:s|ing|ments?)?|paid|repa(?:y|ys|id|ying|yments?))\b|\btowards?\s+(?:it|that|them|(?:the|my|our|a|this)\s+(?:[\w'’-]+\s+)?(?:card|loan|debt|mortgage|balance)s?)\b/i;
/** Words naming an actual debt, or the minimum due on one. */
const A_DEBT =
  /\b(?:debts?|loans?|credit[- ]cards?|cards?|mortgages?|owe[sd]?|owing|borrow\w*|minimum)\b/i;
/** Living expenses: a payment for one is that expense, never a debt payment. */
const LIVING = new RegExp(
  [
    FIELD_WORDS.monthlyEssentialsCents!.source,
    FIELD_WORDS.monthlyDiningEntertainmentCents!.source,
    FIELD_WORDS.monthlyDiscretionaryTravelCents!.source,
    String.raw`\b(?:insurance|premiums?|subscriptions?|utilit\w*|phone|internet|electric\w*|childcare|daycare|tuition|gym)\b`,
  ].join('|'),
  'i',
);

/** The debts a payment can be for: a closed list (a payment for anything else is that thing). */
const DEBT_KIND =
  /^(?:car|auto|vehicle|student|loans?|debts?|cards?|credit|mortgages?|personal|minimum)$/i;
/** Words between "payment" and what it is for that do not say what it is for. */
const PAYMENT_ADJECTIVE = /^(?:monthly|regular|usual|current|required|total|\$[\d,.]+k?)$/i;
/** Words before "payment" that leave it unnamed ("make a payment", "the payment"). */
const UNNAMED =
  /^(?:the|my|our|your|their|his|her|its|this|that|these|those|a|an|each|every|one|any|no|make|makes|made|making|is|are|was|were|be|been|and|or|of|for|in|on|with|to)$/i;
/** "For" followed by what is paid for; a time or a pronoun ("for the next year", "for it") is not one. */
const PAID_FOR =
  /\bfor\s+(?:(?:the|my|our|a|an|his|her|their|your)\s+)?([\w'’-]+)(?:\s+([\w'’-]+))?/gi;
const NOT_A_THING =
  /^(?:next|another|now|it|that|them|this|each|every|years?|months?|weeks?|days?|\d[\d,.]*|\$[\d,.]+k?)$/i;

/**
 * What the payment in this clause is for, by the words attached to it, or null when they do not
 * say (Codex review of 88b269f). "My club membership payment", "paying $350 for the club" are
 * for something other than a debt, whatever debt the rest of the sentence mentions; "my car loan
 * payment" and "paying $300 for my student loan" are debt payments. Debts are a closed list,
 * so anything else named as the thing paid for is not a debt.
 */
function paymentFor(clause: string): 'debt' | 'other' | null {
  const kinds = new Set<'debt' | 'other'>();
  const word = (w: string) => w.replace(/[’']s$/i, '').replace(/[^\w$,.-]/g, '');
  for (const m of clause.matchAll(/\b(?:re)?payments?\b/gi)) {
    const before = clause.slice(0, m.index).trim().split(/\s+/).map(word).reverse();
    const named = before.find((w) => w && !PAYMENT_ADJECTIVE.test(w));
    if (!named || UNNAMED.test(named)) continue;
    kinds.add(DEBT_KIND.test(named) ? 'debt' : 'other');
  }
  if (/\b(?:pay(?:s|ing)?|paid|repa(?:y|ys|id|ying))\b/i.test(clause))
    for (const m of clause.matchAll(PAID_FOR)) {
      const [first, second] = [word(m[1]), m[2] ? word(m[2]) : ''];
      if (NOT_A_THING.test(first)) continue;
      kinds.add(DEBT_KIND.test(first) || DEBT_KIND.test(second) ? 'debt' : 'other');
    }
  return kinds.has('debt') ? 'debt' : kinds.has('other') ? 'other' : null;
}

/** The sentence of the message that holds this amount. */
function sentenceOf(message: string, e: MoneyExpression): string {
  const before = message.slice(0, e.start);
  const start = Math.max(...['. ', '? ', '! ', '\n'].map((end) => before.lastIndexOf(end))) + 1;
  const after = message.slice(e.start).search(/[.?!](?:\s|$)/);
  return message.slice(start, after < 0 ? undefined : e.start + after + 1);
}

/**
 * The fields the words describing this one amount name. The nearest words decide: the part of
 * its clause since the last comma, then its whole clause, then its sentence when that sentence
 * holds no other amount ("We'd like to retire at 60 and spend about $7,000 a month"). A wider
 * scope is read only when the nearer one names nothing, so a reference elsewhere ("my car loan
 * is still outstanding") never outweighs what the amount's own words say. What a total includes
 * and framing phrases are not descriptions. Saving or contributing is never retirement spending.
 */
function describedFields(message: string, e: MoneyExpression): Field[] {
  const strip = (text: string) => text.replace(INCLUDED, ' ').replace(FRAMING, ' ');
  const offset = e.clause.indexOf(e.text);
  const near =
    offset < 0 ? e.clause : e.clause.slice(e.clause.slice(0, offset).lastIndexOf(',') + 1);
  const sentence = sentenceOf(message, e);
  const scopes = [near, e.clause, ...(moneyExpressions(sentence).length === 1 ? [sentence] : [])];
  let fields: Field[] = [];
  for (const scope of scopes) {
    const own = strip(scope);
    const named = (Object.keys(DESCRIBES) as Field[]).filter((f) => names(own, DESCRIBES[f]!));
    const saving = named.includes('monthlySavingsCents');
    fields = named.filter((f) => !(saving && f === 'monthlyRetirementSpendingCents'));
    if (fields.length) break;
  }
  // Money put into investments each month ("$600 a month into my 401(k)") is the monthly
  // set-aside; the balance it adds to is still asked about separately.
  if (fields.includes('eligibleInvestmentsCents') && (e.period === 'month' || isContribution(e)))
    fields = [...new Set([...fields, 'monthlySavingsCents' as Field])];
  return paymentReading(strip(e.clause), strip(sentence), fields);
}

/**
 * What paying words make of an amount (PR #65 audit of ba7e74c). A payment toward a debt is
 * never that debt's balance. It is a debt payment only when the words link it to an actual debt
 * ("my car loan payment", "paying $300 a month on a student loan", "we're paying $350 a month
 * toward it" after the card it pays), and never when they name a living expense: a rent or
 * insurance payment is that expense, whatever the word "payment" suggests. The sentence may
 * supply the debt only when the amount's own clause names nothing else and the payment is not
 * named as being for something else (`paymentFor`): "My club membership payment is $350
 * monthly, and I still owe on my car loan" is a membership, not the car loan.
 */
function paymentReading(clause: string, sentence: string, fields: Field[]): Field[] {
  if (!names(clause, PAYING)) return fields;
  const flows = fields.filter((f) => f !== 'debtCents');
  const otherwiseUnnamed = flows.every((f) => f === 'monthlyCommittedCents');
  // What the payment's own words say it is for decides; only an unnamed payment ("we pay $350
  // a month", "toward it") may take its debt from the rest of the sentence.
  const paidFor = paymentFor(clause);
  const linked =
    paidFor === 'debt' ||
    (paidFor === null &&
      !names(clause, LIVING) &&
      (names(clause, A_DEBT) || (otherwiseUnnamed && names(sentence, A_DEBT))));
  return linked ? [...new Set([...flows, 'monthlyDebtPaymentCents' as Field])] : flows;
}

/**
 * The evidence contract every monetary proposal passes, whoever made it (PR #65 Codex reviews of
 * 736b1ab and 328cd36). An amount whose own words describe a field can only be one of the fields
 * they describe, even when another field was just asked about. An amount whose words describe
 * no field can only be the field the app's question selected; after a clarification or any
 * other question that selects no field, it stays unknown. A correction keeps its own target.
 */
function evidenceProblem(input: Conversation, field: Field, e: MoneyExpression): boolean {
  if (corrects(input, field)) return false;
  const described = describedFields(input.message, e);
  return described.length ? !described.includes(field) : askedField(input) !== field;
}

/** Fields that are added up somewhere (spending, savings, balances): one amount, one of them. */
const ADDITIVE_FIELDS: readonly string[] = [
  ...COMPONENT_FIELDS,
  'monthlySavingsCents',
  'emergencySavingsCents',
  'eligibleInvestmentsCents',
  'debtCents',
  'monthlyDebtPaymentCents',
];

/**
 * One occurrence of an amount is never two additive notes (Codex technical audit, P1). Notes from
 * the same message that locate to the same occurrence under different additive fields are all
 * dropped: the category is not guessed, and the same money is never counted twice. Separate
 * occurrences of an equal amount ("groceries are $800 and the electricity bill is $800") keep
 * their own notes. Shared by the local parser and Gemini proposals.
 */
export function oneFieldPerAmount<T extends Pick<Fact, 'field' | 'value' | 'evidence'>>(
  input: Pick<IntakeRequest, 'message'>,
  facts: T[],
): T[] {
  const occurrence = (f: T) => {
    if (!ADDITIVE_FIELDS.includes(f.field) || typeof f.value !== 'number') return null;
    const e = locateFact(input.message, f.field, f.value, f.evidence);
    return e && e !== 'ambiguous' ? e.start : null;
  };
  const fieldsAt = new Map<number, Set<string>>();
  for (const f of facts) {
    const at = occurrence(f);
    if (at !== null) fieldsAt.set(at, (fieldsAt.get(at) ?? new Set()).add(f.field));
  }
  return facts.filter((f) => {
    const at = occurrence(f);
    return at === null || fieldsAt.get(at)!.size === 1;
  });
}

const TAKE_HOME = 'About how much does your household take home each month, after tax?';

/** The one question for an amount that cannot be used as said; also for withdrawn notes. */
export function questionFor(
  field: Field | 'income',
  problem: FactProblem,
  e: MoneyExpression,
): string {
  // Repeats the person's words only as they wrote them: "$48,000 a year", not a rearrangement.
  const adjacent = e.periodText && e.clause.includes(`${e.text} ${e.periodText}`);
  const stated = adjacent ? `${e.text} ${e.periodText}` : e.text;
  if (problem === 'ambiguous')
    return `You mentioned ${e.text} more than once, for different things. Could you tell me each amount with what it is for and how often it comes up?`;
  if (problem === 'flow_or_balance')
    return field === 'eligibleInvestmentsCents'
      ? `Is ${e.text} what you invest each month, or the total you have invested now?`
      : `Is ${e.text} what you set aside each month, or the total you have set aside for emergencies now?`;
  if (problem === 'unclear_bucket' && field === 'eligibleInvestmentsCents')
    return `Is the ${e.text} you mentioned emergency savings, investments, home savings, or something else?`;
  if (problem === 'unclear_bucket')
    return `Is the ${e.text} you mentioned set aside just for emergencies, or is it for something else, like a home or investments?`;
  if (problem === 'already_recorded')
    return `You’ve already told me about that expense, so I’ve kept it as it was recorded. If ${stated} is a separate expense, what is it for?`;
  if (problem === 'known_debt_payment')
    return `Is ${stated} the debt payment you already gave me, or a different bill? If it’s that same payment, tell me whether it’s already included in your other bills. If it’s a different bill, tell me what it’s for.`;
  if (problem === 'total_not_component')
    return `Is ${stated} all of your spending, or only necessities? I use necessities, other required bills, meals out and fun, and travel separately.`;
  if (field === 'income' || field === 'monthlyIncomeCents') {
    if (problem === 'unclear_basis')
      return `I can’t tell whether ${stated} is before or after tax, and I only use take-home pay. ${TAKE_HOME}`;
    if (problem === 'unclear_period')
      return `I can’t tell what period ${stated} covers, and I only use monthly take-home pay. ${TAKE_HOME}`;
    return `I only use monthly take-home pay, and I won’t convert ${stated} for you. ${TAKE_HOME}`;
  }
  if (problem === 'non_monthly')
    return `I only use monthly amounts, and I won’t convert ${stated} for you. What is that amount per month?`;
  return `Is ${stated} a monthly amount, or does it cover some other period?`;
}

/** Problems the person is asked about (the rest are dropped without a question). */
export const ASK_ABOUT: readonly FactProblem[] = [
  'non_monthly',
  'unclear_period',
  'gross_income',
  'unclear_basis',
  'ambiguous',
  'unclear_bucket',
  'flow_or_balance',
  'total_not_component',
  'already_recorded',
  'known_debt_payment',
];

/**
 * The question to ask when an amount's period or income basis cannot be used: for anything
 * proposed as a monthly fact, and for income the person mentioned that was not proposed at all.
 */
export function clarifyingQuestion(
  input: Conversation,
  attempts: readonly { field: Field; raw: string; evidence: string }[],
): string | null {
  for (const a of attempts) {
    const n = numericToken(a.raw);
    if (!a.field.endsWith('Cents') || n === undefined) continue;
    const { problem, expression } = factProblem(input, a.field, n, a.evidence);
    if (problem && expression && ASK_ABOUT.includes(problem))
      return questionFor(a.field, problem, expression);
  }
  for (const e of moneyExpressions(input.message)) {
    if (e.hypothetical || e.negated || isContribution(e)) continue;
    if (e.basis === 'gross') return questionFor('income', 'gross_income', e);
    if (e.basis === 'unclear' && INCOME.test(e.clause))
      return questionFor('income', 'unclear_basis', e);
    if (e.period === 'other' && INCOME.test(e.clause))
      return questionFor('income', 'non_monthly', e);
  }
  return null;
}
