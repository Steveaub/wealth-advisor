import { BUCKET_WORDS as SHARED_BUCKET_WORDS } from '@/lib/intake/bucket-words';
import {
  isReportable,
  localReports,
  moneyExpressions,
  requestExpression,
} from '@/lib/intake/money-meaning';
import { z } from 'zod';
import { askedMonthlyAmount } from '@/lib/intake/response-selection';
import type { AdvisorContext } from './engine-context';
import type { AdvisorTurn } from './contracts';

/**
 * Conversational requests (natural conversations, PR 2). The model (or the local parser) may
 * only ASK for one of these; deterministic code decides whether it stands, against the engine
 * view rebuilt for this turn and the person's own words. Nothing here changes the plan: choosing
 * an option only proposes steps, and accepting or reporting is a card the person must click.
 */
export const REQUEST_TYPES = [
  'show',
  'compare',
  'try_amount',
  'choose_option',
  'draft_accept',
  'draft_report',
] as const;

export const modelRequestSchema = z
  .object({
    type: z.enum(REQUEST_TYPES),
    /** show: which view. */
    view: z.string().max(20).optional(),
    /** choose_option: an option id from the context. */
    optionId: z.string().max(120).optional(),
    /** draft_accept / draft_report: a plan step id from the context. */
    stepId: z.string().max(120).optional(),
    /** try_amount / draft_report: a short EXACT quote from the current message with the amount. */
    evidence: z.string().max(200).optional(),
  })
  .strict();
export type ModelRequest = z.infer<typeof modelRequestSchema>;

export type DropReason =
  | 'unknown_type'
  | 'unknown_view'
  | 'no_options'
  | 'unknown_option'
  | 'option_not_available'
  | 'unknown_step'
  | 'step_not_proposed'
  | 'step_not_reportable'
  | 'amount_not_quoted'
  | 'amount_out_of_range'
  | 'several_drafts'
  | 'not_a_choice'
  | 'not_asked'
  | 'not_a_report'
  | 'not_monthly'
  | 'too_many';

type Intent = AdvisorTurn['intents'][number];
const VIEWS = ['today', 'safety', 'freedom', 'goals', 'plan'] as const;
const MAX_CENTS = 100_000_000;
/**
 * The amount in an exact quote from the person's message, or null. The quote must appear in the
 * message and hold one amount, complete as written: "$5" quoted from "$500", or "$2.5" from
 * "$2.5k", is refused (Codex PR #45). A model can never supply a number the person did not say.
 */
export function quotedCents(evidence: string | undefined, message: string): number | null {
  return requestExpression(message, evidence)?.cents ?? null;
}

/** Whether the person stated a non-monthly period for the quoted amount. Only months are tried. */
export function statedNonMonthly(evidence: string, message: string): boolean {
  const period = requestExpression(message, evidence)?.period;
  return period === 'other' || period === 'unclear';
}

function optionAvailable(c: AdvisorContext, id: string): 'ok' | 'unknown' | 'unavailable' {
  const o = c.options;
  if (!o) return 'unknown';
  if (o.kind === 'retirement') {
    const x = o.options.find((v) => v.id === id);
    if (!x) return 'unknown';
    return x.fits && o.basis === 'confirmed' ? 'ok' : 'unavailable';
  }
  const x = o.options.find((v) => v.id === id);
  if (!x) return 'unknown';
  return x.status === 'ready' ? 'ok' : 'unavailable';
}

/**
 * Turns requests into the intents the app applies, dropping anything the engine view does not
 * support. At most one draft (accept or report) stands per turn, so one message can never
 * line up several approvals; drafts are still only cards the person must click.
 */
export function validateRequests(
  requests: readonly ModelRequest[],
  context: AdvisorContext | null,
  message: string,
): { intents: Intent[]; dropped: DropReason[] } {
  const intents: Intent[] = [];
  const dropped: DropReason[] = [];
  const drafts = requests.filter((r) => r.type === 'draft_accept' || r.type === 'draft_report');
  for (const r of requests) {
    if (intents.length >= 3) {
      dropped.push('too_many');
      continue;
    }
    if ((r.type === 'draft_accept' || r.type === 'draft_report') && drafts.length > 1) {
      dropped.push('several_drafts');
      continue;
    }
    const reason = check(r);
    if (typeof reason === 'string') dropped.push(reason);
    else intents.push(reason);
  }
  return { intents, dropped };

  function check(r: ModelRequest): Intent | DropReason {
    switch (r.type) {
      case 'show':
        return VIEWS.includes(r.view as (typeof VIEWS)[number])
          ? { type: 'show', view: r.view as (typeof VIEWS)[number] }
          : 'unknown_view';
      case 'compare':
        return context?.options
          ? { type: 'compare', scenarioIds: context.options.options.map((o) => o.id).slice(0, 4) }
          : 'no_options';
      case 'try_amount': {
        const kind = context?.options?.kind;
        if (kind !== 'emergency' && kind !== 'retirement') return 'no_options';
        const cents = quotedCents(r.evidence, message);
        if (cents === null) return 'amount_not_quoted';
        if (cents <= 0 || cents > MAX_CENTS) return 'amount_out_of_range';
        // Options are monthly. A yearly, weekly or other stated period is never converted (the
        // intake rule: ask instead), so the amount is not tried at all (Codex PR #45).
        if (statedNonMonthly(r.evidence!, message)) return 'not_monthly';
        return { type: 'try_amount', monthlyCents: cents };
      }
      case 'choose_option': {
        if (!context || !r.optionId) return 'unknown_option';
        const state = optionAvailable(context, r.optionId);
        if (state === 'unknown') return 'unknown_option';
        if (state === 'unavailable') return 'option_not_available';
        // The person's own words must select this very option; a model's request alone never
        // does ("show me the options" selects nothing).
        if (statedChoice(message, context) !== r.optionId) return 'not_a_choice';
        return { type: 'propose_actions', scenarioId: r.optionId };
      }
      case 'draft_accept': {
        const step = context?.plan?.steps.find((s) => s.id === r.stepId);
        if (!step) return 'unknown_step';
        // A question about a step, or thinking aloud about it, never brings up its accept card.
        if (!askedToAccept(message)) return 'not_asked';
        return step.decision === 'proposed'
          ? { type: 'draft_accept', stepId: step.id }
          : 'step_not_proposed';
      }
      case 'draft_report': {
        const step = context?.plan?.steps.find((s) => s.id === r.stepId);
        if (!step) return 'unknown_step';
        if (step.kind !== 'contribution' || step.decision === 'dismissed')
          return 'step_not_reportable';
        const quoted = requestExpression(message, r.evidence);
        if (!quoted) return 'amount_not_quoted';
        const cents = quoted.cents;
        if (cents <= 0 || cents > MAX_CENTS) return 'amount_out_of_range';
        // A report needs money the person says moved: not a balance, a plan or a "what if".
        if (!isReportable(quoted)) return 'not_a_report';
        return { type: 'draft_report', stepId: step.id, amountCents: cents };
      }
      default:
        return 'unknown_type';
    }
  }
}

// ---------------------------------------------------------------------------
// Local parser: common phrasings, no model. Its output goes through validateRequests too.
// ---------------------------------------------------------------------------

const MONEY = String.raw`\$\s?\d[\d,]*(?:\.\d{1,2})?(?:\s?k\b)?`;
const NEGATED = /\b(?:not|don'?t|didn'?t|haven'?t|hasn'?t|never|no|won'?t|can'?t|isn'?t)\b/i;
/** A clause about what might or will happen, not what was done. */
const HYPOTHETICAL =
  /\b(?:if|would|could|should|might|plan(?:ning)? to|going to|will|want to|hope to|need to)\b/i;
const OPTIONS = /\b(?:options|choices|alternatives|what (?:could|can) (?:we|i) (?:do|change))\b/i;
const TRY = new RegExp(
  String.raw`\bwhat if (?:we|i)\s+(?:saved|save|put|invested|invest|set aside|put aside)\s+(?:away\s+)?(${MONEY})(?:\s*(?:a|per|each)\s*month)?`,
  'i',
);
const ACCEPT =
  /\b(?:accept(?: it| that| the step)?|approve(?: it| that)?|add (?:it|that|the step) to (?:my|our) plan|yes,? (?:let'?s|please)? ?(?:do|add|accept) (?:it|that))\b/i;
/** Thinking about accepting, rather than asking to: no card, an explanation instead. */
const EXPLORING =
  /\b(?:if|should|would|could|might|may|whether|maybe|before|after|once|when|until|unless|considering|thinking about|wondering|not sure)\b/i;

/** A question without its question mark: "do i accept this". */
const ASKING = /^\s*(?:do|does|did|is|are|what|why|how|when|where|who|shall)\b/i;

/**
 * Affirmative intent to accept, in this message: the accept words, stated plainly. Never a
 * question, a negation or a musing. The one rule for the local parser and for Gemini's requests.
 */
export function askedToAccept(message: string): boolean {
  return (
    ACCEPT.test(message) &&
    !message.includes('?') &&
    !NEGATED.test(message) &&
    !EXPLORING.test(message) &&
    !ASKING.test(message)
  );
}

const CHOOSE = /\b(?:go with|choose|pick|let'?s do|we'?ll take|use)\b/i;

/**
 * Words naming where a contribution goes, matched to a step by its actual target bucket (not its
 * id), so a home plan's post-purchase top-up counts as emergency savings too (Codex PR #45).
 */
const BUCKET_WORDS: [
  RegExp,
  (bucket: string, goalKind: (id: string) => string | undefined) => boolean,
][] = [
  // The shared account vocabulary, as the intake checks use it ("IRA", "401(k)", "brokerage").
  [SHARED_BUCKET_WORDS.emergency, (b) => b === 'reserve'],
  [SHARED_BUCKET_WORDS.investments, (b) => b === 'investments'],
  [/\b(?:home|house|down payment|deposit)\b/i, (b, kind) => kind(b) === 'home'],
];

/**
 * Where the money went ("to emergency savings", "into our investments", "in my emergency fund",
 * "for the house"), after the amount.
 */
const DESTINATION =
  /\b(?:into|in|to|towards?|for)\s+(?:my |our |the )?(401\(?k\)?[a-z' ]{0,30}|[a-z' ]{1,40})/i;
/** A destination that opens the sentence, before its amount ("Into our brokerage account, …"). */
const LEADING_DESTINATION =
  /^\s*(?:into|to|towards?|for)\s+(?:my |our |the )?(401\(?k\)?[a-z' ]{0,30}|[a-z' ]{1,40})/i;
/** Where it came from ("from emergency savings"), after the amount. */
const SOURCE =
  /\b(?:from|out of)\s+(?:my |our |the )?([a-z']+(?: [a-z']+){0,3}?)(?=\s+(?:into|to|towards?)\b|[.,;!?]|$)/i;

/**
 * The option the person's own words select, or undefined. Choosing proposes a new plan, so it
 * takes a choice verb, a plain statement (never a question, an "if", a negation or "C or A")
 * and words that name exactly one option: a letter for home options, "recommended" or
 * "planned" for the planned amount, "all" for everything available. Both the local parser and
 * the model's choose_option go through this, so the model alone can never select (Codex PR #45).
 */
export function statedChoice(message: string, c: AdvisorContext | null): string | undefined {
  const o = c?.options;
  if (!o || !CHOOSE.test(message) || !affirmativeChoice(message)) return undefined;
  const letters = new Set(
    [...message.matchAll(/\b(?:option|scenario|plan)\s+([A-D])\b/gi)].map((m) =>
      m[1].toUpperCase(),
    ),
  );
  if (letters.size > 1) return undefined;
  if (o.kind === 'home') return [...letters][0];
  const planned = /\b(?:recommend(?:ed|ation)?|planned|our plan(?:ned)? savings)\b/i.test(message);
  const all = /\b(?:all|everything|the most)\b/i.test(message);
  // Naming both ("all available instead of the planned amount") cannot be resolved safely:
  // one of them may be named only to reject it, so nothing is chosen (Codex PR #45).
  if (planned && all) return undefined;
  if (planned) return o.kind === 'emergency' ? (o.recommendedId ?? undefined) : 'invest-planned';
  if (all) return o.kind === 'emergency' ? 'all' : 'invest-all';
  return undefined;
}

/**
 * A plain, settled choice: no question, condition, negation, "this or that", or contrast
 * ("instead of", "rather than", "but", "over", "except"), which names an option to reject it.
 */
export function affirmativeChoice(message: string): boolean {
  return (
    !message.includes('?') &&
    !NEGATED.test(message) &&
    !HYPOTHETICAL.test(message) &&
    !/\b(?:or|instead|rather than|but|over|except|versus|vs)\b/i.test(message)
  );
}

/** Clause breaks that end an amount's own words (a semicolon, a colon or a dash). */
const CLAUSE_BREAK = /[;:]|\s[-–—]\s/g;

type Report = ReturnType<typeof localReports>[number];
type ReportDecision = { request?: ModelRequest; unclear?: Report };

/**
 * What to do with the first-person reports in a message (Codex PR #53). Each amount's
 * destination is read only from its own words: the stretch of its sentence between the previous
 * amount or clause break and the next one. A destination may follow the amount ("…$900 into
 * emergency savings") or open that stretch ("Into our brokerage account, I moved $500"); if both
 * are stated and differ, it is unclear. A card is offered only when exactly one amount resolves
 * to exactly one accepted step and every other amount resolves somewhere else. An amount whose
 * destination cannot be bound is `unclear`, and the person is asked, never guessed for.
 */
function reportDecision(
  message: string,
  c: AdvisorContext | null,
  reports: readonly Report[],
): ReportDecision {
  // A condition, a question or a correction anywhere ("…if the transfer went through", "…? No,
  // I did not.") means no contribution is a settled fact, so nothing is drafted (Codex PR #45).
  if (NEGATED.test(message) || HYPOTHETICAL.test(message) || message.includes('?')) return {};
  const accepted = (c?.plan?.steps ?? []).filter(
    (s) => s.kind === 'contribution' && s.decision === 'accepted',
  );
  const goalKind = (id: string) => c?.goals.find((g) => g.id === id)?.kind;
  const amounts = moneyExpressions(message);

  /** The amount's own words: from the previous amount or clause break to the next one. */
  const ownWords = (r: Report) => {
    const { text, start } = r.sentence;
    const end = start + text.length;
    const breaks = [...text.matchAll(CLAUSE_BREAK)].map((m) => start + m.index!);
    const from = Math.max(
      start,
      ...amounts.filter((e) => e.end <= r.start && e.start >= start).map((e) => e.end),
      ...breaks.filter((b) => b < r.start).map((b) => b + 1),
    );
    const to = Math.min(
      end,
      ...amounts.filter((e) => e.start >= r.end && e.start < end).map((e) => e.start),
      ...breaks.filter((b) => b >= r.end),
    );
    return { before: message.slice(from, r.start), after: message.slice(r.end, to) };
  };

  /** A step id; 'none' (it went somewhere with no single accepted step); or unbound. */
  const target = (r: Report): string => {
    const { before, after } = ownWords(r);
    // Money taken from one of the person's own buckets is never a contribution to it.
    const source = SOURCE.exec(after)?.[1];
    if (source && BUCKET_WORDS.some(([w]) => w.test(source))) return 'none';
    const leading = LEADING_DESTINATION.exec(before)?.[1];
    const stated = [DESTINATION.exec(after)?.[1], leading].filter((d): d is string => Boolean(d));
    // One amount naming two or more accounts ("into emergency savings and my IRA, split
    // equally", "…or into my IRA", either order) is ambiguous: it is never divided or guessed,
    // and no step is chosen. Every account named after the amount, or leading it, counts.
    const mentioned = BUCKET_WORDS.filter(([w]) => w.test(after) || (leading && w.test(leading)));
    if (mentioned.length > 1) return 'unclear';
    const buckets = stated.map((d) => BUCKET_WORDS.find(([w]) => w.test(d)));
    // A stated destination must be a supported one ("to pay rent" is not).
    if (buckets.some((b) => !b)) return stated.length > 1 ? 'unclear' : 'none';
    // The verb can name the destination too: "invested" means investments (Codex PR #45).
    if (r.verb === 'invested') buckets.push(BUCKET_WORDS[1]);
    if (new Set(buckets).size > 1) return 'unclear';
    const named = buckets[0];
    if (!named) return 'unnamed';
    // More than one matching step (say, the reserve and its top-up) is ambiguous: no card.
    const matching = accepted.filter(
      (s) => s.targetBucket !== null && named[1](s.targetBucket, goalKind),
    );
    return matching.length === 1 ? matching[0].id : 'none';
  };
  const targets = reports.map(target);
  const draft = (i: number): ReportDecision => ({
    request: { type: 'draft_report', stepId: targets[i], evidence: reports[i].text },
  });

  if (reports.length === 1) {
    if (targets[0] === 'unnamed') {
      // With no destination named, the only accepted step stands in only if nothing in the
      // message points somewhere else; any other mention of a bucket makes it unclear.
      if (BUCKET_WORDS.some(([w]) => w.test(message)) || accepted.length !== 1)
        return { unclear: reports[0] };
      return {
        request: { type: 'draft_report', stepId: accepted[0].id, evidence: reports[0].text },
      };
    }
    if (targets[0] === 'unclear') return { unclear: reports[0] };
    return targets[0] === 'none' ? {} : draft(0);
  }
  // Several amounts: every one must be bound, and exactly one may match an accepted step.
  const unbound = targets.findIndex((t) => t === 'unnamed' || t === 'unclear');
  if (unbound >= 0) return { unclear: reports[unbound] };
  const found = targets.flatMap((t, i) => (t === 'none' ? [] : [i]));
  if (found.length > 1) return { unclear: reports[found[0]] };
  return found.length === 1 ? draft(found[0]) : {};
}

/**
 * The question to ask when the person reported money but which account it went into cannot be
 * told from their words, or null. No card is offered then; it repeats the amount as written.
 */
export function unresolvedReportQuestion(message: string, c: AdvisorContext | null): string | null {
  if (TRY.test(message)) return null;
  const reports = localReports(message);
  if (!reports.length) return null;
  const { unclear } = reportDecision(message, c, reports);
  return unclear
    ? `I couldn’t tell which account the ${unclear.text} you mentioned went into, so I haven’t offered to record it. Could you tell me that amount and its account on its own?`
    : null;
}

/**
 * Requests for the most common ways people ask to see options, try an amount, pick an option,
 * accept a step or report progress. Anything unclear yields nothing (the person can use the
 * Plan view or rephrase); everything returned is still validated and still needs a click.
 */
export function localRequests(message: string, c: AdvisorContext | null): ModelRequest[] {
  const out: ModelRequest[] = [];
  const steps = c?.plan?.steps ?? [];

  // A hypothetical ("what if we saved $1,000") is an amount to try, never a contribution.
  const tryAmount = TRY.exec(message);
  if (tryAmount) {
    out.push({ type: 'try_amount', evidence: tryAmount[1] });
    return out;
  }
  // "How long until the reserve is full at $700 a month?": the amount is tried as an option, so
  // the answer line and the Plan view show the same timeline.
  const timed = askedMonthlyAmount(message);
  if (timed) {
    out.push({ type: 'try_amount', evidence: timed });
    return out;
  }

  const reports = localReports(message);
  if (reports.length) {
    const decided = reportDecision(message, c, reports);
    if (decided.request) out.push(decided.request);
    return out;
  }

  if (askedToAccept(message)) {
    const proposed = steps.filter((s) => s.decision === 'proposed');
    if (proposed.length === 1) out.push({ type: 'draft_accept', stepId: proposed[0].id });
    return out;
  }

  if (CHOOSE.test(message) && c?.options) {
    const id = statedChoice(message, c);
    if (id) out.push({ type: 'choose_option', optionId: id });
    return out;
  }

  if (OPTIONS.test(message)) out.push({ type: 'compare' });
  return out;
}

/** A short reply line for a request the app acted on, from the request alone (no new figures). */
export function requestLine(intent: Intent): string | null {
  switch (intent.type) {
    case 'compare':
      return 'Here are your options in the Plan view, with what each leaves for other goals.';
    case 'try_amount':
      return 'I added the amount you named to your options in the Plan view.';
    case 'propose_actions':
      return 'Here is the plan for that option. Nothing starts until you accept a step.';
    case 'draft_accept':
      return 'Please confirm below. Nothing is added to your plan until you do.';
    case 'draft_report':
      return 'Please confirm the amount below. It will be labeled reported, not verified.';
    default:
      return null;
  }
}
