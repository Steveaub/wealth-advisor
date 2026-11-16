import { fieldLabel } from '@/components/advisor/labels';
import { money } from '@/components/format';
import type { Fact, Field, IntakeRequest } from '@/lib/intake/contracts';
import {
  ASK_ABOUT,
  correctionTarget,
  designates,
  factProblem,
  moneyExpressions,
  questionFor,
} from '@/lib/intake/money-meaning';
import { BUCKET_WORDS } from '@/lib/intake/bucket-words';
import { sentences } from '@/lib/intake/grounding';
import { MAX_EVIDENCE_CHARS, redactSensitive, type FactField } from '@/lib/profile/facts';
import { letterId } from '@/lib/state/reducer';
import { TO_INTAKE } from './context';
import { advisorTurnSchema, type AdvisorTurn } from './contracts';

/**
 * Corrections and the pending-note lifecycle (docs/specs/POST_LIVE_TEST_IMPROVEMENTS.md, P1b,
 * decision D2). Everything here is decided by the app's own checks on the person's words, never
 * by the model, and every outcome is still a note for the person to confirm:
 *
 * - A new note for a field with an earlier pending note replaces it (the browser's reducer marks
 *   the earlier one superseded); a reply line says what it replaces. A change to a confirmed
 *   value waits for "Looks right" as before.
 * - The same value said again is not a correction: nothing new is noted.
 * - "Also", "another", "in addition": the new amount may be added to the old one, which the app
 *   never sums or guesses, so nothing is noted and the person is asked.
 * - "Actually, it's $15,000": the field is the one amount the previous message noted. With
 *   several, the person is asked which one it replaces.
 * - A pending note whose amount the person now describes as something else (another bucket, a
 *   total, or no longer for emergencies) is withdrawn, with a fixed line saying why.
 */

type Conversation = Pick<IntakeRequest, 'message' | 'turnId'> &
  Partial<Pick<IntakeRequest, 'history' | 'state'>>;
type Withdrawal = NonNullable<AdvisorTurn['withdrawals']>[number];

const FROM_INTAKE = Object.fromEntries(
  Object.entries(TO_INTAKE).map(([profile, intake]) => [intake, profile]),
) as Partial<Record<Field, FactField>>;

const PENDING: readonly Fact['status'][] = ['proposed', 'estimated'];
const WITHDRAW = ['wrong_bucket', 'unclear_bucket', 'total_not_component'] as const;
/** "Also", "another": possibly money in addition to the earlier amount, never a replacement. */
const ADDITIVE =
  /\b(?:also|another|additional|in addition|as well|extra|on top|separate(?:ly)?|different|second)\b/i;
/** Words that say the person is correcting what they said before. */
const CORRECTING =
  /\b(?:actually|correction|sorry|i meant|my mistake|oops|isn['’]t|not|instead|rather)\b/i;
/**
 * Words that point back at money already mentioned ("that $20,000", "the same amount", "it's").
 * An equal amount alone never shows two funds are the same money (Codex PR #58).
 */
const REFERS_BACK =
  /\b(?:that|this|the|those|same)\s+\$|\b(?:that|this|the same)\s+(?:money|amount|figure|number|balance|savings)\b|\bit(?:['’]s|\s+is|\s+was)\b/i;

const label = (field: Field) => {
  const profile = FROM_INTAKE[field];
  return (profile ? fieldLabel(profile) : field).toLowerCase();
};
const amount = (field: Field, cents: number) =>
  `${money(cents)}${field.startsWith('monthly') ? ' a month' : ''}`;

/** What the money is for now, in the person's terms, for the withdrawal line. */
function nowFor(clause: string): string {
  if (designates(clause, 'home')) return 'your home';
  if (designates(clause, 'emergency')) return 'emergencies';
  if (BUCKET_WORDS.investments.test(clause)) return 'investments';
  return 'something else';
}

function withdrawalLine(f: Fact, reason: Withdrawal['reason'], clause: string): string {
  const note = `the earlier ${label(f.field)} note for ${amount(f.field, f.value as number)}`;
  if (reason === 'wrong_bucket')
    return `I removed ${note} because you said that money is for ${nowFor(clause)}.`;
  if (reason === 'total_not_component')
    return `I removed ${note} because you said that amount is a total, not only ${label(f.field)}.`;
  return `I removed ${note} because it isn’t clear that money is set aside for emergencies.`;
}

/** The person's own sentence holding a quote (the model may quote only part of it). */
function sentenceOf(message: string, quote: string): string {
  const at = message.indexOf(quote);
  if (at < 0) return quote;
  return (
    sentences(message).find((x) => at >= x.start && at < x.start + x.text.length)?.text ?? quote
  );
}

/** The turn's facts in intake terms, for comparing with the notes on record. */
function intakeView(f: AdvisorTurn['facts'][number]) {
  const field = TO_INTAKE[f.field];
  if (!field || !field.endsWith('Cents') || typeof f.value !== 'number') return null;
  // Only like-for-like amounts compare: monthly flows and balances, never converted.
  if (field.startsWith('monthly') ? f.period !== 'monthly' : f.period !== undefined) return null;
  return { field, cents: f.value };
}

export function withCorrections(turn: AdvisorTurn, request: Conversation): AdvisorTurn {
  const state = request.state;
  if (!state) return turn;
  const input = { message: request.message, history: request.history ?? [], state };
  const expressions = moneyExpressions(request.message);
  const lines: string[] = [];
  const questions: string[] = [];
  const withdrawals: Withdrawal[] = [];

  // 1. Pending notes the person's words now contradict.
  for (const f of state.facts) {
    if (!PENDING.includes(f.status) || typeof f.value !== 'number' || !f.field.endsWith('Cents'))
      continue;
    if (!expressions.some((e) => e.cents === f.value)) continue;
    const { problem, expression } = factProblem(input, f.field, f.value / 100, request.message);
    const reason = WITHDRAW.find((r) => r === problem);
    if (!reason || !expression) continue;
    // Only a reclassification of that same money withdraws it: the sentence must correct or point
    // back at it, and must not present it as other money ("separately", "another").
    const said =
      sentences(request.message).find(
        (x) => expression.start >= x.start && expression.start < x.start + x.text.length,
      )?.text ?? expression.clause;
    if (ADDITIVE.test(said)) continue;
    if (!CORRECTING.test(said) && (reason === 'unclear_bucket' || !REFERS_BACK.test(said)))
      continue;
    withdrawals.push({ factId: f.id, reason });
    lines.push(withdrawalLine(f, reason, expression.clause));
    if (reason !== 'wrong_bucket') questions.push(questionFor(f.field, reason, expression));
  }

  // 2. "Actually, it's $15,000": the field is the one amount the previous message noted.
  let facts = [...turn.facts];
  const target = correctionTarget(input);
  const [only] = expressions;
  const notedHere = (cents: number) => facts.some((f) => intakeView(f)?.cents === cents);
  if (target?.kind === 'several' && !notedHere(only.cents))
    questions.push(
      `Which amount from your last message should the ${only.text} replace? Please say it with what it’s for, like “emergency savings are ${only.text}”.`,
    );
  if (target?.kind === 'field' && !notedHere(only.cents)) {
    const field = FROM_INTAKE[target.field];
    // Knowing which field is corrected never skips that field's own checks: "$9,000 a month
    // before taxes" is not take-home pay (Codex PR #58). The person is asked instead.
    const evidence = only.clause.trim();
    const { problem, expression } = factProblem(input, target.field, only.cents / 100, evidence);
    if (problem && expression && ASK_ABOUT.includes(problem)) {
      const ask = questionFor(target.field, problem, expression);
      if (!turn.reply.includes(ask)) questions.push(ask);
    }
    if (field && !problem && only.cents !== target.previousCents)
      facts.push({
        id: letterId('fact'),
        field,
        value: only.cents,
        ...(target.field.startsWith('monthly') ? { period: 'monthly' as const } : {}),
        estimated: false,
        evidence: redactSensitive(evidence).slice(0, MAX_EVIDENCE_CHARS),
        turnId: request.turnId,
      });
  }

  // 3. Each note against the value on record for its field: repeat, addition or replacement.
  facts = facts.filter((f) => {
    const view = intakeView(f);
    if (!view) return true;
    const onRecord = state.facts.filter(
      (x) =>
        x.field === view.field &&
        typeof x.value === 'number' &&
        !withdrawals.some((w) => w.factId === x.id),
    );
    const pending = onRecord.filter((x) => PENDING.includes(x.status));
    const confirmed = onRecord.find((x) => x.status === 'confirmed');
    const earlier = pending.at(-1) ?? confirmed;
    if (!earlier) return true;
    // The same value said again adds nothing.
    if (earlier.value === view.cents) return false;
    const was = amount(view.field, earlier.value as number);
    // The new amount as the person said it; the period is the field's own.
    const now = money(view.cents);
    if (ADDITIVE.test(sentenceOf(request.message, f.evidence))) {
      questions.push(
        `Is the ${money(view.cents)} for ${label(view.field)} in place of the ${was} you mentioned, or in addition to it? If it’s in addition, tell me the new total; I don’t add amounts up for you.`,
      );
      return false;
    }
    lines.push(
      pending.length
        ? `I noted ${now} for ${label(view.field)} in place of your earlier note of ${was}. Nothing changes until you confirm it.`
        : `I noted ${now} for ${label(view.field)}. Your confirmed ${was} stays in use until you confirm the change.`,
    );
    return true;
  });

  if (!lines.length && !questions.length && facts.length === turn.facts.length) return turn;
  // The local fallback's generic intake question would ignore the correction; say what changed.
  const generic = turn.mode === 'local' && !turn.facts.length && !turn.goals.length;
  const reply = [...lines, ...(generic ? [] : [turn.reply]), questions[0]]
    .filter(Boolean)
    .join(' ')
    .slice(0, 1800);
  return advisorTurnSchema.parse({
    ...turn,
    facts,
    reply,
    ...(withdrawals.length ? { withdrawals } : {}),
  });
}
