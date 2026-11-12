import type { Conversation, Result } from './harness';

/**
 * Pure helpers for the opt-in live Gemini evaluation (scripts/eval-gemini-live.ts): which
 * conversations to play, how many model calls that is, and how many of the app's own clarifying
 * questions the replies contain. Nothing here calls a model.
 */

export interface LiveArgs {
  dryRun: boolean;
  /** Maximum model calls; required for a live run. */
  budget: number | null;
  /** Conversation ids or categories; empty means all. */
  only: string[];
}

export function parseLiveArgs(argv: readonly string[]): LiveArgs | string {
  const args: LiveArgs = { dryRun: false, budget: null, only: [] };
  for (const a of argv) {
    if (a === '--dry-run') args.dryRun = true;
    else if (a.startsWith('--budget=')) {
      const n = Number(a.slice('--budget='.length));
      if (!Number.isSafeInteger(n) || n < 1) return `--budget must be a whole number above 0.`;
      args.budget = n;
    } else if (a.startsWith('--only='))
      args.only = a
        .slice('--only='.length)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    else return `Unknown option ${a}. Use --dry-run, --budget=N and --only=id-or-category,…`;
  }
  return args;
}

/** Conversations the live run can play (none the route must refuse), filtered by --only. */
export function selectConversations(
  all: readonly Conversation[],
  only: readonly string[],
): Conversation[] | string {
  const playable = all.filter((c) => !c.turns.some((t) => t.rejected));
  if (!only.length) return playable;
  const unknown = only.filter((o) => !playable.some((c) => c.id === o || c.category === o));
  if (unknown.length) return `No playable conversation or category named: ${unknown.join(', ')}.`;
  return playable.filter((c) => only.includes(c.id) || only.includes(c.category));
}

/**
 * Time between live model calls: 6.5 seconds, about 9 a minute, well under the free tier's
 * 15 requests a minute for gemini-3.5-flash-lite (AI Studio, checked 2026-11-12).
 */
export const LIVE_PACE_MS = 6_500;

/**
 * The live run's hard limits. `take` sends nothing past the budget, and the first call that
 * did not come back from Gemini (quota, billing, credential, timeout or unusable output) stops
 * the run, so a failing project is never called again.
 */
export function callGuard(budget: number) {
  let made = 0;
  let stopped: string | null = null;
  return {
    made: () => made,
    stopped: () => stopped,
    /** Whether one more call may be sent; if so, it is counted. */
    take(): boolean {
      if (stopped !== null || made >= budget) return false;
      made += 1;
      return true;
    },
    record(result: { mode: string; fallbackReason?: string }) {
      if (result.mode !== 'gemini') stopped = result.fallbackReason ?? 'unknown';
    },
  };
}

/** One model call per turn. The live driver also enforces this as a hard cap. */
export const plannedCalls = (conversations: readonly Conversation[]) =>
  conversations.reduce((n, c) => n + c.turns.length, 0);

/** The app's own clarifying questions about an amount's period, tax basis or ambiguity. */
const CLARIFYING =
  /I can’t tell (?:whether|what period)|I won’t convert|more than once, for different things|a monthly amount, or does it cover some other period/;

/** Clarifying questions the app asked, per conversation: the clarification burden. */
export function clarificationCounts(results: readonly Result[]) {
  return results.map((r) => ({
    id: r.id,
    questions: r.replies.filter((reply) => CLARIFYING.test(reply)).length,
  }));
}
