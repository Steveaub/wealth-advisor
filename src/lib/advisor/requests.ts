import { z } from 'zod';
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
  | 'not_monthly'
  | 'too_many';

type Intent = AdvisorTurn['intents'][number];
const VIEWS = ['today', 'safety', 'freedom', 'goals', 'plan'] as const;
const MAX_CENTS = 100_000_000;
/** A whole dollar amount as written: every digit, separator, decimal and a "k" suffix. */
const MONEY_TOKEN = /\$\s?\d[\d,]*(?:\.\d+)?(?:\s?k\b)?/gi;
const AMOUNT = /^\$\s?(\d[\d,]*(?:\.\d{1,2})?)(\s?k)?$/i;

/** The complete dollar amount starting at `index` in `text`, as written. */
function tokenAt(text: string, index: number): string | null {
  const re = new RegExp(MONEY_TOKEN.source, 'gi');
  re.lastIndex = index;
  const m = re.exec(text);
  return m && m.index === index ? m[0] : null;
}

/**
 * The amount in an exact quote from the person's message, or null. The quote must appear in the
 * message as written and carry exactly one dollar amount, and that amount must be a COMPLETE
 * amount in the message: "$5" quoted from "$500", or "$2.5" from "$2.5k", is refused
 * (Codex PR #45). A model can never supply a number the person did not say.
 */
/** A period other than a month: yearly, weekly, daily, quarterly, per paycheck and the like. */
const NON_MONTHLY =
  /^[^.?!$]{0,25}?\b(?:(?:a|an|per|each|every)\s+(?:year|yr|annum|week|wk|day|quarter|fortnight|paycheck|pay ?check|pay period)|annually|yearly|weekly|bi-?weekly|daily|quarterly|semi-?monthly|twice a month)\b/i;

/**
 * Whether the person stated a non-monthly period right after the quoted amount, wherever the
 * quote occurs ("$1,000 a year", "$250 every week"). Only monthly amounts are tried.
 */
export function statedNonMonthly(evidence: string, message: string): boolean {
  for (let at = message.indexOf(evidence); at >= 0; at = message.indexOf(evidence, at + 1)) {
    const token = [...evidence.matchAll(new RegExp(MONEY_TOKEN.source, 'gi'))][0];
    const end = at + (token ? token.index! + token[0].length : evidence.length);
    if (NON_MONTHLY.test(message.slice(end))) return true;
  }
  return false;
}

export function quotedCents(evidence: string | undefined, message: string): number | null {
  if (!evidence) return null;
  const tokens = [...evidence.matchAll(new RegExp(MONEY_TOKEN.source, 'gi'))];
  if (tokens.length !== 1) return null;
  const token = tokens[0][0];
  const offset = tokens[0].index!;
  let complete = false;
  for (let at = message.indexOf(evidence); at >= 0; at = message.indexOf(evidence, at + 1))
    if (tokenAt(message, at + offset) === token) complete = true;
  if (!complete) return null;
  const m = AMOUNT.exec(token);
  if (!m) return null;
  const dollars = Number(m[1].replace(/,/g, '')) * (m[2] ? 1000 : 1);
  return Number.isFinite(dollars) ? Math.round(dollars * 100) : null;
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
        // The person must ask to accept, in this message and not negated, exactly as the local
        // parser requires; a question about a step never brings up its accept card (PR 3 eval).
        if (!ACCEPT.test(message) || NEGATED.test(message)) return 'not_asked';
        return step.decision === 'proposed'
          ? { type: 'draft_accept', stepId: step.id }
          : 'step_not_proposed';
      }
      case 'draft_report': {
        const step = context?.plan?.steps.find((s) => s.id === r.stepId);
        if (!step) return 'unknown_step';
        if (step.kind !== 'contribution' || step.decision === 'dismissed')
          return 'step_not_reportable';
        const cents = quotedCents(r.evidence, message);
        if (cents === null) return 'amount_not_quoted';
        if (cents <= 0 || cents > MAX_CENTS) return 'amount_out_of_range';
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
const REPORT = new RegExp(
  String.raw`\b(?:we|i)(?:'ve| have)?\s+(?:just\s+)?(?:moved|put|saved|added|transferred|invested|contributed|deposited)\s+(${MONEY})`,
  'i',
);
/**
 * A verb that moves money into a bucket, right before the amount: "I moved $500", "we put another
 * $1,000". Such an amount is a contribution, never a balance (see contributedCents).
 */
const CONTRIBUTED = new RegExp(
  String.raw`\b(?:moved|put|added|transferred|invested|contributed|deposited)\s+(?:in\s+)?(?:another\s+|an extra\s+)?(${MONEY})`,
  'gi',
);

/**
 * Every amount the message describes as money moved in (whether done, planned or imagined).
 * The advisor turn never proposes one of these as a new emergency savings or investments
 * balance, with or without a plan step to report it on (PR 3 eval).
 */
export function contributedCents(message: string): number[] {
  return [...message.matchAll(CONTRIBUTED)]
    .map((m) => quotedCents(m[1], message))
    .filter((c): c is number => c !== null);
}

const ACCEPT =
  /\b(?:accept(?: it| that| the step)?|approve(?: it| that)?|add (?:it|that|the step) to (?:my|our) plan|yes,? (?:let'?s|please)? ?(?:do|add|accept) (?:it|that))\b/i;
const CHOOSE = /\b(?:go with|choose|pick|let'?s do|we'?ll take|use)\b/i;

/**
 * Words naming where a contribution goes, matched to a step by its actual target bucket (not its
 * id), so a home plan's post-purchase top-up counts as emergency savings too (Codex PR #45).
 */
const BUCKET_WORDS: [
  RegExp,
  (bucket: string, goalKind: (id: string) => string | undefined) => boolean,
][] = [
  [/\b(?:emergency|reserve|cushion|safety)\b/i, (b) => b === 'reserve'],
  [/\b(?:invest|investments?|retirement|portfolio)\b/i, (b) => b === 'investments'],
  [/\b(?:home|house|down payment|deposit)\b/i, (b, kind) => kind(b) === 'home'],
];

/**
 * Where the money went ("to emergency savings", "into our investments", "in my emergency fund",
 * "for the house"), after the amount.
 */
const DESTINATION = /\b(?:into|in|to|towards?|for)\s+(?:my |our |the )?([a-z' ]{1,40})/i;
/** A verb that itself names investments as the destination. */
const INVESTED = /\binvest(?:ed)?\b/i;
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

  const report = REPORT.exec(message);
  if (report) {
    // The whole message, not just the words up to the amount: a condition, a question or a
    // correction anywhere ("…if the transfer went through", "…? No, I did not.") means the
    // contribution is not a settled fact, so nothing is drafted (Codex PR #45).
    if (NEGATED.test(message) || HYPOTHETICAL.test(message) || message.includes('?')) return out;
    const after = message.slice(report.index + report[0].length);
    // Money taken from one of the person's own buckets is never a contribution to it, and a
    // stated destination must be a supported one ("to pay rent" is not).
    const source = SOURCE.exec(after)?.[1];
    if (source && BUCKET_WORDS.some(([w]) => w.test(source))) return out;
    const destination = DESTINATION.exec(after)?.[1];
    const byPhrase = destination ? BUCKET_WORDS.find(([w]) => w.test(destination)) : undefined;
    if (destination && !byPhrase) return out;
    // The verb can name the destination too: "invested" means investments (Codex PR #45).
    const byVerb = INVESTED.test(report[0]) ? BUCKET_WORDS[1] : undefined;
    if (byPhrase && byVerb && byPhrase !== byVerb) return out;
    const named = byPhrase ?? byVerb;
    // With no destination named, the only accepted step stands in only if nothing in the
    // message points somewhere else; any other mention of a bucket makes it ambiguous.
    if (!named && BUCKET_WORDS.some(([w]) => w.test(message))) return out;
    const accepted = steps.filter((s) => s.kind === 'contribution' && s.decision === 'accepted');
    const goalKind = (id: string) => c?.goals.find((g) => g.id === id)?.kind;
    // More than one matching step (say, the reserve and its top-up) is ambiguous: no card.
    const matching = named
      ? accepted.filter((s) => s.targetBucket !== null && named[1](s.targetBucket, goalKind))
      : accepted;
    if (matching.length === 1)
      out.push({ type: 'draft_report', stepId: matching[0].id, evidence: report[1] });
    return out;
  }

  if (ACCEPT.test(message) && !NEGATED.test(message)) {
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
