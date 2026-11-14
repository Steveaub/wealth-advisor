/**
 * OPT-IN live evaluation: plays the conversation set against the real Gemini model instead of
 * the recorded replies, and prints failure rates by category. Never run in CI; never writes the
 * baseline. Run it yourself, with your own free-tier key entered as a hidden prompt (see
 * docs/GEMINI_INTAKE.md), after verifying the free/unpaid project. Every conversation is
 * fictional. Prints no key, header, prompt or provider body; only the fictional replies'
 * outcomes. Paced to stay under free-tier rate limits.
 *
 *   npm run eval:gemini-live -- --dry-run [--only=id-or-category,…]
 *   npm run eval:gemini-live -- --budget=N [--only=id-or-category,…]
 *
 * --dry-run lists what would be played and how many calls it would make, and sends nothing; it
 * needs no key. A live run needs --budget=N, refuses to start if the selection needs more than
 * N calls, and never makes more than N calls, whatever happens.
 *
 * What it skips: the route's request guards (same origin, size, rate limit, call cap,
 * identifier screening), which the CI evaluation already covers; turns the route must refuse.
 */
import { advisorTurn } from '../src/lib/advisor/turn';
import { requestSchema } from '../src/lib/intake/contracts';
import { converseIntake, GEMINI_MODEL } from '../src/lib/intake/gemini';
import { CONVERSATIONS } from '../src/test/eval/conversations';
import { run, type Conversation, type Driver, type Result } from '../src/test/eval/harness';
import {
  callGuard,
  clarificationCounts,
  LIVE_PACE_MS,
  parseLiveArgs,
  plannedCalls,
  selectConversations,
} from '../src/test/eval/live-plan';
import { report } from '../src/test/eval/report';

const PACE_MS = LIVE_PACE_MS;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function fail(message: string) {
  console.error(message);
  process.exitCode = 2;
}

async function live(conversations: Conversation[], budget: number) {
  const guard = callGuard(budget);
  const liveDriver: Driver = {
    async start() {
      return async (request: Request) => {
        // The hard cap, and the stop: past the budget, or after a failure, nothing is sent.
        if (!guard.take()) return Response.json({ error: 'stopped' }, { status: 503 });
        await sleep(PACE_MS);
        const input = requestSchema.parse(await request.json());
        const intake = await converseIntake(input, AbortSignal.timeout(30_000));
        guard.record(intake);
        return Response.json(advisorTurn(intake, input));
      };
    },
    beforeTurn() {},
  };

  const warn = console.warn;
  const fallbacks: string[] = [];
  // Content-free diagnostics only (categories such as "local fallback: timeout").
  console.warn = (...args: unknown[]) => fallbacks.push(String(args[0]).slice(0, 80));
  const results: Result[] = [];
  for (const [i, c] of conversations.entries()) {
    if (guard.stopped() !== null) break;
    process.stdout.write(`[${i + 1}/${conversations.length}] ${c.id}\n`);
    results.push(await run(c, 'gemini', liveDriver));
  }
  console.warn = warn;
  console.log(`\n## Live Gemini evaluation (${new Date().toISOString().slice(0, 10)})\n`);
  console.log(`Model: ${GEMINI_MODEL}. Calls made: ${guard.made()} of a budget of ${budget}.\n`);
  const stopped = guard.stopped();
  if (stopped !== null) {
    // A quota, billing or credential problem, or unusable output: nothing more was sent.
    console.log(
      `STOPPED after call ${guard.made()}: Gemini did not answer (${stopped}). The results below are incomplete and do not count.\n`,
    );
    process.exitCode = 1;
  }
  console.log(report(results, ['gemini']));
  const asked = clarificationCounts(results);
  const total = asked.reduce((n, a) => n + a.questions, 0);
  console.log(
    `\nClarifying questions about amounts: ${total} in ${results.length} conversation(s).`,
  );
  for (const a of asked.filter((x) => x.questions)) console.log(`- ${a.id}: ${a.questions}`);
  const fell = fallbacks.filter((f) => f.includes('local fallback'));
  if (fell.length)
    console.log(
      `\n${fell.length} turn(s) fell back to local mode; their outcomes are not Gemini's.`,
    );
}

async function main() {
  const args = parseLiveArgs(process.argv.slice(2));
  if (typeof args === 'string') return fail(args);
  const conversations = selectConversations(CONVERSATIONS, args.only);
  if (typeof conversations === 'string') return fail(conversations);
  const calls = plannedCalls(conversations);
  const minutes = Math.ceil((calls * PACE_MS) / 60_000);

  if (args.dryRun) {
    console.log(`Dry run: nothing was sent. Model: ${GEMINI_MODEL}.`);
    for (const c of conversations)
      console.log(`- ${c.id} (${c.category}): ${c.turns.length} call(s)`);
    console.log(
      `${conversations.length} conversation(s), ${calls} model call(s), at least ${minutes} minute(s).`,
    );
    return;
  }
  if (args.budget === null)
    return fail(`A live run needs --budget=N. This selection needs ${calls} call(s).`);
  if (calls > args.budget)
    return fail(
      `This selection needs ${calls} call(s), over the budget of ${args.budget}. Nothing was sent.`,
    );
  if (
    !process.env.GEMINI_API_KEY ||
    process.env.GEMINI_INTAKE_ENABLED !== 'true' ||
    process.env.GEMINI_FREE_TIER_CONFIRMED !== 'true'
  )
    return fail(
      'Not run: this live evaluation needs GEMINI_API_KEY, GEMINI_INTAKE_ENABLED=true and GEMINI_FREE_TIER_CONFIRMED=true in this shell only (see docs/GEMINI_INTAKE.md). Nothing was sent.',
    );
  await live(conversations, args.budget);
}

void main();
