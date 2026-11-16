import { BUCKET_WORDS } from '@/lib/intake/bucket-words';
import { sentences } from '@/lib/intake/grounding';
import { isContribution, moneyExpressions, type MoneyExpression } from '@/lib/intake/money-meaning';
import type { AdvisorTurn, ProposedGoal } from './contracts';
import type { AdvisorContext } from './engine-context';

/**
 * Home-goal details from the person's own words (docs/specs/POST_LIVE_TEST_IMPROVEMENTS.md, P3,
 * decision D4). Local and deterministic: no provider-schema change, no model reading. Each
 * amount is read in its own clause, with its own period, and becomes at most one detail:
 *
 * - saved for the home: home words, a balance verb ("saved", "have"), no period, not money
 *   moved this month (a contribution) and not a wish or a target;
 * - rent now: rent words and a monthly period;
 * - housing after purchase: after-purchase words, housing words and a monthly period; the
 *   person's estimate by nature.
 *
 * The target month is never inferred ("in about three years" stays for the person to set), no
 * amount is converted between periods, and nothing is proposed unless there is exactly one home
 * goal (noted or confirmed, or proposed in this very message). Everything proposed is still a
 * note: the person confirms it, and a change to a confirmed goal waits as a revision.
 */

export type HomeDetail = 'savedCents' | 'currentHousingCents' | 'ownerHousingCents';

const HELD = /\b(?:saved|have|has|got|set aside|put aside|put away|sitting|holds?)\b/i;
const RENT = /\b(?:rent|rental)\b/i;
const AFTER =
  /\b(?:after (?:we |i )?(?:buy|buying|bought|purchas\w*|the purchase|move in|moving in)|once (?:we|i) (?:buy|own|move in|purchase)|when (?:we|i) (?:buy|own)|as (?:home)?owners?|owning)\b/i;
const HOUSING = /\b(?:housing|mortgage|payments?|costs?|cost|ownership|own)\b/i;
/** "Our house emergency fund": emergency money (PR #55), never the home's savings. */
const HOME_EMERGENCY = new RegExp(
  `(?:${BUCKET_WORDS.home.source})\\s+(?:${BUCKET_WORDS.emergency.source})`,
  'i',
);

const LABELS: Record<HomeDetail, string> = {
  savedCents: 'saved for the home',
  currentHousingCents: 'rent',
  ownerHousingCents: 'housing cost after buying',
};

/** Whether the sentence holding this amount asks something: a question is not a statement. */
function inQuestion(message: string, e: MoneyExpression): boolean {
  const s = sentences(message).find((x) => e.start >= x.start && e.end <= x.start + x.text.length);
  return !!s && s.text.trim().endsWith('?');
}

type Reading = { detail: HomeDetail; e: MoneyExpression } | { ask: string; e: MoneyExpression };

/** What one amount says about the home goal, if anything. */
function read(message: string, e: MoneyExpression): Reading | null {
  const c = e.clause;
  if (e.negated || inQuestion(message, e)) return null;
  const monthly = (detail: HomeDetail): Reading =>
    e.period === 'month'
      ? { detail, e }
      : {
          ask:
            e.period === 'other'
              ? `I use monthly housing costs and don’t convert ${e.periodText ?? 'other'} amounts. What is the ${e.text} ${LABELS[detail]} per month?`
              : `Is the ${e.text} ${LABELS[detail]} per month?`,
          e,
        };
  if (AFTER.test(c) && HOUSING.test(c)) return monthly('ownerHousingCents');
  if (RENT.test(c) && !e.hypothetical) return monthly('currentHousingCents');
  if (
    BUCKET_WORDS.home.test(c) &&
    !HOME_EMERGENCY.test(c) &&
    HELD.test(c) &&
    e.period === null &&
    !isContribution(e) &&
    !e.hypothetical &&
    !e.aspirational
  )
    return { detail: 'savedCents', e };
  return null;
}

export interface HomeDetails {
  /** One proposal per detail, with the home goal's own id; merged by the client for review. */
  goals: ProposedGoal[];
  /** Start offsets of the amounts used as details: none of them is also a fact. */
  claimed: number[];
  /** One question when an amount looks like a home detail but cannot be used as said. */
  question: string | null;
}

const NONE: HomeDetails = { goals: [], claimed: [], question: null };
const ACTIVE = ['provisional', 'confirmed'];

/**
 * The home-goal details in `message`, for the one home goal there is: in the engine view, or
 * proposed by this turn. With several home goals, or none, nothing is proposed and the person is
 * asked which goal the money belongs to (rent alone, an ordinary expense, is never asked about).
 */
export function homeGoalDetails(
  message: string,
  context: AdvisorContext | null,
  turnGoals: AdvisorTurn['goals'],
  turnId: string,
): HomeDetails {
  const readings = moneyExpressions(message)
    .map((e) => read(message, e))
    .filter((r): r is Reading => r !== null);
  if (!readings.length) return NONE;

  const homes = new Map<string, string>();
  for (const g of context?.goals ?? [])
    if (g.kind === 'home' && ACTIVE.includes(g.status)) homes.set(g.id, g.name);
  for (const g of turnGoals) if (g.kind === 'home') homes.set(g.id, g.name);

  const found = readings.filter(
    (r): r is Extract<Reading, { detail: HomeDetail }> => 'detail' in r,
  );
  const first = readings[0].e.text;
  if (homes.size !== 1) {
    // Rent on its own is an ordinary expense; only home money and owner costs need a goal.
    if (!readings.some((r) => !('detail' in r) || r.detail !== 'currentHousingCents')) return NONE;
    return {
      ...NONE,
      question:
        homes.size > 1
          ? `You have more than one home goal. Which one is the ${first} you mentioned for?`
          : `Which goal is the ${first} you mentioned for? If it’s for buying a home, tell me about that goal and I’ll note it.`,
    };
  }
  const [[id, name]] = [...homes];

  // Two amounts for one detail: which is meant cannot be told, so neither is used.
  const twice = new Set(
    found
      .filter((r, i) => found.findIndex((x) => x.detail === r.detail) !== i)
      .map((r) => r.detail),
  );
  const used = found.filter((r) => !twice.has(r.detail));
  const asks = readings.filter((r): r is Extract<Reading, { ask: string }> => 'ask' in r);
  const question =
    asks[0]?.ask ??
    (twice.size
      ? `I heard more than one amount for the ${LABELS[[...twice][0]]}. Which one should I note?`
      : null);

  return {
    goals: used.map((r) => ({
      id,
      kind: 'home' as const,
      name,
      [r.detail]: r.e.cents,
      evidence: r.e.clause
        .trim()
        .replace(/[,;:]+$/, '')
        .slice(0, 280),
      turnId,
    })),
    claimed: used.map((r) => r.e.start),
    question,
  };
}
