import { sentences } from '@/lib/intake/grounding';
import {
  designates,
  isContribution,
  moneyExpressions,
  type MoneyExpression,
} from '@/lib/intake/money-meaning';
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

/*
 * A savings balance must be stated as money already saved or held, by the amount's own words
 * (Codex PR #57): a verb of holding right before it ("we've saved $20,000", "we have $15,000"),
 * a saving word right after it ("$15,000 saved"), or a savings noun stated as that amount ("our
 * down payment savings are $20,000"). "We have found a house priced at $400,000" is none of them.
 */
const QUALIFIER = String.raw`(?:(?:about|around|roughly|over|almost|nearly|just|already|only|close to)\s+)*`;
const HELD_BEFORE = new RegExp(
  String.raw`\b(?:saved(?:\s+up)?|have|has|got|holding|hold|set aside|put aside|put away|sitting on)\s+${QUALIFIER}$`,
  'i',
);
const HELD_AFTER =
  /^\s*(?:already\s+)?(?:saved|set aside|put aside|put away|in savings|sitting)\b/i;
const SAVINGS_IS = new RegExp(
  String.raw`\b(?:savings|saved|fund|set aside)\s+(?:(?:is|are|was|of|at|totals?|stands? at|comes? to|now)\s+)+${QUALIFIER}$`,
  'i',
);
/** A price, a value, a target or a shortfall: never money already saved. */
const NOT_A_BALANCE =
  /\b(?:pric\w*|costs?|costing|worth|valued?|value|appraised|list(?:ed|ing)|asking|offer\w*|for sale|sells?|selling|sold|need(?:s|ed)?|requires?|required|target\w*|goal|aim|wants?|short|remaining|left to|to go|more)\b/i;
/** Money moved in a time window or as a recurring flow: a contribution, not today's total. */
const MOVING =
  /\b(?:set aside|put aside|put away|put|moved|added|transferred|deposited|contributed|saved|saving|save|saves)\b/i;
const WINDOW =
  /\b(?:this|last|each|every)\s+(?:month|year|week|paycheck|pay ?period)\b|\btoday\b|\byesterday\b/i;
const RENT = /\b(?:rent|rental)\b/i;
const AFTER =
  /\b(?:after (?:we |i )?(?:buy|buying|bought|purchas\w*|the purchase|move in|moving in)|once (?:we|i) (?:buy|own|move in|purchase)|when (?:we|i) (?:buy|own)|as (?:home)?owners?|owning)\b/i;
const HOUSING = /\b(?:housing|mortgage|payments?|costs?|cost|ownership|own)\b/i;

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

type Reading =
  | { detail: HomeDetail; e: MoneyExpression }
  | { ask: string; e: MoneyExpression; contribution?: true };

/** Where the amount stands in its own clause: the words just before it and just after it. */
function around(e: MoneyExpression) {
  const at = e.clause.lastIndexOf(e.text);
  return { before: e.clause.slice(0, at), after: e.clause.slice(at + e.text.length) };
}

/** What one amount says about the home goal, if anything. */
function read(message: string, e: MoneyExpression, reported: readonly number[]): Reading | null {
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

  // Saved for the home: the clause must name the home positively, and an explicit emergency
  // designation wins in either order ("$12,000 in emergency savings rather than a down
  // payment", "for the house, not emergencies… $12,000 for emergencies"), Codex PR #57.
  if (!designates(c, 'home') || designates(c, 'emergency')) return null;
  if (e.hypothetical || e.aspirational) return null;
  const { before, after } = around(e);
  // Money added this month, or every month, is a contribution: it never replaces the total. The
  // existing report card records it when the turn offers one; otherwise the person is asked.
  if (
    (isContribution(e) || e.movedInWindow || WINDOW.test(c) || e.period !== null) &&
    MOVING.test(c)
  )
    return reported.includes(e.cents)
      ? null
      : {
          ask: `I haven’t noted the ${e.text} as saved for the home: it sounds like money added, and the home goal keeps the total saved. How much is saved for the home in total now?`,
          e,
          contribution: true,
        };
  if (e.period !== null || NOT_A_BALANCE.test(c)) return null;
  return HELD_BEFORE.test(before) || HELD_AFTER.test(after) || SAVINGS_IS.test(before)
    ? { detail: 'savedCents', e }
    : null;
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
  /** Amounts this turn already offers to record as a contribution (a report card). */
  reported: readonly number[] = [],
): HomeDetails {
  const readings = moneyExpressions(message)
    .map((e) => read(message, e, reported))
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
