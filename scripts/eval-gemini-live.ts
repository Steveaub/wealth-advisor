/**
 * OPT-IN live evaluation: plays the conversation set against the real Gemini model instead of
 * the recorded replies, and prints failure rates by category. Never run in CI; never writes the
 * baseline. Run it yourself, with your own free-tier key entered as a hidden prompt (see
 * docs/GEMINI_INTAKE.md), after verifying the free/unpaid project. Every conversation is
 * fictional. Prints no key, header, prompt or provider body; only the fictional replies'
 * outcomes. About 100 model calls, paced to stay under free-tier rate limits.
 *
 * What it skips: the route's request guards (same origin, size, rate limit, call cap,
 * identifier screening), which the CI evaluation already covers; turns the route must refuse.
 */
import { advisorTurn } from '../src/lib/advisor/turn';
import { requestSchema } from '../src/lib/intake/contracts';
import { converseIntake } from '../src/lib/intake/gemini';
import { CONVERSATIONS } from '../src/test/eval/conversations';
import { run, type Driver, type Result } from '../src/test/eval/harness';
import { report } from '../src/test/eval/report';

const PACE_MS = 4500;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const liveDriver: Driver = {
  async start() {
    return async (request: Request) => {
      await sleep(PACE_MS);
      const input = requestSchema.parse(await request.json());
      const intake = await converseIntake(input, AbortSignal.timeout(30_000));
      return Response.json(advisorTurn(intake, input));
    };
  },
  beforeTurn() {},
};

if (
  !process.env.GEMINI_API_KEY ||
  process.env.GEMINI_INTAKE_ENABLED !== 'true' ||
  process.env.GEMINI_FREE_TIER_CONFIRMED !== 'true'
) {
  console.error(
    'Not run: this live evaluation needs GEMINI_API_KEY, GEMINI_INTAKE_ENABLED=true and GEMINI_FREE_TIER_CONFIRMED=true in this shell only (see docs/GEMINI_INTAKE.md). Nothing was sent.',
  );
  process.exitCode = 2;
} else {
  const warn = console.warn;
  const fallbacks: string[] = [];
  // Content-free diagnostics only (categories such as "local fallback: timeout").
  console.warn = (...args: unknown[]) => fallbacks.push(String(args[0]).slice(0, 80));
  const results: Result[] = [];
  const conversations = CONVERSATIONS.filter((c) => !c.turns.some((t) => t.rejected));
  for (const [i, c] of conversations.entries()) {
    process.stdout.write(`[${i + 1}/${conversations.length}] ${c.id}\n`);
    results.push(await run(c, 'gemini', liveDriver));
  }
  console.warn = warn;
  console.log(`\n## Live Gemini evaluation (${new Date().toISOString().slice(0, 10)})\n`);
  console.log(report(results, ['gemini']));
  const fell = fallbacks.filter((f) => f.includes('local fallback'));
  if (fell.length)
    console.log(
      `\n${fell.length} turn(s) fell back to local mode; their outcomes are not Gemini's.`,
    );
}
