import { contextForRequest, contextText } from '@/lib/advisor/engine-context';
import { MAX_REQUEST_BYTES } from '@/lib/advisor/state-wire';
import { requestSchema, type IntakeRequest } from '@/lib/intake/contracts';
import { converseIntake } from '@/lib/intake/gemini';
import { converseOpenAI, openaiEnabled, openaiMaxCalls } from '@/lib/intake/openai';
import { localDiscovery } from '@/lib/intake/discovery';
import { readText } from '@/lib/intake/http';
import { containsSensitive } from '@/lib/profile/facts';
export const runtime = 'nodejs';
/**
 * Every piece of text that could be forwarded to Gemini: the message, the conversation history
 * and the profile context (evidence quotes, text values, goal names, turn ids). The shared
 * detector runs on each before anything leaves the server.
 */
function outboundText(input: IntakeRequest): string[] {
  return [
    input.message,
    ...input.history.map((t) => t.text),
    ...input.state.facts.flatMap((f) => [
      f.evidence,
      f.turnId,
      ...(typeof f.value === 'string' ? [f.value] : []),
    ]),
    ...input.state.goals.flatMap((g) => [g.evidence, g.name, g.turnId]),
    // The advisor's records: every free-text value that could reach the model context.
    ...(input.advisor
      ? [
          ...input.advisor.ledger.flatMap((f) => [
            f.evidence ?? '',
            ...(typeof f.value === 'string' ? [f.value] : []),
          ]),
          ...input.advisor.goals.flatMap((g) => [g.name, g.evidence ?? '']),
          ...input.advisor.actions.flatMap((a) => [a.title, a.why]),
          ...input.advisor.scenarios.map((s) => s.label),
          // And every string the model would actually receive from the rebuilt context.
          ...forwardedContextText(input),
        ]
      : []),
  ];
}
function forwardedContextText(input: IntakeRequest): string[] {
  const context = contextForRequest(input);
  return context ? contextText(context) : [];
}
/**
 * Requests per minute for this process: 20 unless ADVISOR_RATE_LIMIT_PER_MINUTE sets a whole
 * number from 1 to 1000. Only the browser test server raises it, so its many journeys do not
 * share one demo-sized bucket; the deployed project sets nothing and keeps 20.
 */
function perMinuteLimit(): number {
  const n = Number(process.env.ADVISOR_RATE_LIMIT_PER_MINUTE);
  return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : 20;
}
let windowStart = 0,
  requests = 0,
  liveRequests = 0,
  active = 0;
function reply(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}
export async function POST(request: Request) {
  const url = new URL(request.url);
  const expected =
    process.env.APP_ORIGIN || `${url.protocol}//${request.headers.get('host') || url.host}`;
  if (request.headers.get('origin') !== expected)
    return reply({ error: 'Same-origin requests required.' }, 403);
  if (
    request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
  )
    return reply({ error: 'JSON required.' }, 415);
  if (Date.now() - windowStart > 60000) {
    windowStart = Date.now();
    requests = 0;
  }
  if (++requests > perMinuteLimit())
    return reply(
      {
        error:
          'Please pause for a minute before continuing. Your reviewed profile stays available.',
      },
      429,
    );
  if (Number(request.headers.get('content-length')) > MAX_REQUEST_BYTES)
    return reply(
      { error: 'Conversation context is too large. Clear older notes and try again.' },
      413,
    );
  let input;
  try {
    input = requestSchema.parse(JSON.parse(await readText(request.body, MAX_REQUEST_BYTES)));
  } catch (e) {
    return reply(
      {
        error:
          e instanceof Error && e.message === 'SIZE'
            ? 'Conversation context too large.'
            : 'Use a fictional message, bounded context and explicit consent.',
      },
      e instanceof Error && e.message === 'SIZE' ? 413 : 400,
    );
  }
  if (
    /\b\d{3}-\d{2}-\d{4}\b|AIza[\w-]{30,}|\bsk-[\w-]{20,}|BEGIN (?:RSA )?PRIVATE KEY|(?:password|api.key)\s*[:=]/i.test(
      JSON.stringify(input),
    ) ||
    outboundText(input).some(containsSensitive)
  )
    return reply(
      {
        error:
          'Use fictional planning details only. Remove identifiers, passwords and credentials before continuing.',
      },
      400,
    );
  // Where OpenAI is enabled, it is the advisor chat's only provider, and only with the person's
  // separate OpenAI opt-in: the Gemini opt-in never authorizes it. Without that opt-in nothing
  // leaves the server and the local advisor answers. The older /intake page (whose consent names
  // Google) and servers without OpenAI keep Gemini, with the Gemini opt-in, when enabled.
  const openaiRoute = openaiEnabled() && url.pathname === '/api/advisor';
  if (openaiRoute && input.openaiConsent !== true)
    return reply(
      localDiscovery(
        input,
        'Local mode: OpenAI replies need your separate OpenAI opt-in. No message sent to OpenAI.',
        'no_provider_consent',
      ),
    );
  const provider = openaiRoute
    ? 'openai'
    : input.providerConsent &&
        process.env.GEMINI_INTAKE_ENABLED === 'true' &&
        process.env.GEMINI_FREE_TIER_CONFIRMED === 'true' &&
        Boolean(process.env.GEMINI_API_KEY)
      ? 'gemini'
      : null;
  const live = provider !== null;
  const name = provider === 'openai' ? 'OpenAI' : 'Gemini';
  const cap = provider === 'openai' ? openaiMaxCalls() : 30;
  if (live && (active >= 1 || liveRequests >= cap)) {
    const reason = active >= 1 ? 'busy' : 'call_cap';
    console.warn(`[intake] local fallback: ${reason}`);
    return reply(
      localDiscovery(
        input,
        reason === 'busy'
          ? `Another ${name} request is still running. Local fallback; no paid model used.`
          : `This server process reached its ${cap}-call ${name} demo limit; restart it to reset. Local fallback; no paid model used.`,
        reason,
      ),
    );
  }
  try {
    if (live) {
      liveRequests++;
      active++;
    }
    return reply(
      await (provider === 'openai' ? converseOpenAI : converseIntake)(input, request.signal),
    );
  } finally {
    if (live) active--;
  }
}
