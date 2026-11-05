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
  | 'too_many';

type Intent = AdvisorTurn['intents'][number];
const VIEWS = ['today', 'safety', 'freedom', 'goals', 'plan'] as const;
const MAX_CENTS = 100_000_000;
const AMOUNT = /\$\s?(\d[\d,]*(?:\.\d{1,2})?)(\s?k\b)?/i;

/**
 * The amount in an exact quote from the person's message, or null: the quote must appear in the
 * message as written and carry exactly one dollar amount. A model can never supply a number the
 * person did not say.
 */
export function quotedCents(evidence: string | undefined, message: string): number | null {
  if (!evidence || !message.includes(evidence)) return null;
  if ((evidence.match(/\$\s?\d/g) ?? []).length !== 1) return null;
  const m = AMOUNT.exec(evidence);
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
        return { type: 'try_amount', monthlyCents: cents };
      }
      case 'choose_option': {
        if (!context || !r.optionId) return 'unknown_option';
        const state = optionAvailable(context, r.optionId);
        if (state === 'unknown') return 'unknown_option';
        if (state === 'unavailable') return 'option_not_available';
        return { type: 'propose_actions', scenarioId: r.optionId };
      }
      case 'draft_accept': {
        const step = context?.plan?.steps.find((s) => s.id === r.stepId);
        if (!step) return 'unknown_step';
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
const ACCEPT =
  /\b(?:accept(?: it| that| the step)?|approve(?: it| that)?|add (?:it|that|the step) to (?:my|our) plan|yes,? (?:let'?s|please)? ?(?:do|add|accept) (?:it|that))\b/i;
const CHOOSE = /\b(?:go with|choose|pick|let'?s do|we'?ll take|use)\b/i;

const BUCKET_WORDS: [RegExp, (id: string) => boolean][] = [
  [/\b(?:emergency|reserve|cushion|safety)\b/i, (b) => b.endsWith(':reserve')],
  [/\b(?:invest|investments?|retirement|portfolio)\b/i, (b) => b.endsWith(':invest')],
  [/\b(?:home|house|down payment|deposit)\b/i, (b) => b.includes(':goal:')],
];

/** The sentence around a match, to check it is not negated ("we haven't moved $500"). */
const clauseBefore = (text: string, index: number) =>
  text.slice(Math.max(0, text.lastIndexOf('.', index) + 1), index);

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
    const clause = clauseBefore(message, report.index) + report[0];
    if (NEGATED.test(clause) || HYPOTHETICAL.test(clause)) return out;
    const accepted = steps.filter((s) => s.kind === 'contribution' && s.decision === 'accepted');
    const named = BUCKET_WORDS.find(([w]) => w.test(message));
    const matching = named ? accepted.filter((s) => named[1](s.id)) : accepted;
    if (matching.length === 1)
      out.push({ type: 'draft_report', stepId: matching[0].id, evidence: report[1] });
    return out;
  }

  if (ACCEPT.test(message) && !NEGATED.test(message)) {
    const proposed = steps.filter((s) => s.decision === 'proposed');
    if (proposed.length === 1) out.push({ type: 'draft_accept', stepId: proposed[0].id });
    return out;
  }

  if (CHOOSE.test(message) && !NEGATED.test(message) && c?.options) {
    const o = c.options;
    const letter = /\b(?:option|scenario|plan)\s+([A-D])\b/i.exec(message)?.[1]?.toUpperCase();
    const id =
      o.kind === 'home'
        ? letter
        : /\b(?:recommend(?:ed|ation)?|planned|our plan(?:ned)? savings)\b/i.test(message)
          ? o.kind === 'emergency'
            ? (o.recommendedId ?? undefined)
            : 'invest-planned'
          : /\b(?:all|everything|the most)\b/i.test(message)
            ? o.kind === 'emergency'
              ? 'all'
              : 'invest-all'
            : undefined;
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
