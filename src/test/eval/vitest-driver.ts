import { vi } from 'vitest';
import type { Driver, Mode, ModelReply } from './harness';

/**
 * The CI driver: each conversation gets fresh route modules, so the per-process rate limit and
 * Gemini call cap start at zero, exactly like a new server. In Gemini mode every turn's model
 * reply is the recorded one, served through a stubbed fetch; no network is ever used (the
 * network guard would refuse it). Callers restore env and globals after each run.
 */
export const vitestDriver: Driver = {
  async start(mode) {
    vi.resetModules();
    vi.stubEnv('ADVISOR_RATE_LIMIT_PER_MINUTE', '1000');
    vi.stubEnv('APP_ORIGIN', '');
    provider = mode;
    vi.stubEnv('OPENAI_INTAKE_ENABLED', mode === 'openai' ? 'true' : 'false');
    if (mode === 'openai') vi.stubEnv('OPENAI_API_KEY', 'test-only-openai-key');
    if (mode === 'gemini') {
      vi.stubEnv('GEMINI_INTAKE_ENABLED', 'true');
      vi.stubEnv('GEMINI_FREE_TIER_CONFIRMED', 'true');
      vi.stubEnv('GEMINI_API_KEY', 'test-only-gemini-key');
    } else vi.stubEnv('GEMINI_INTAKE_ENABLED', 'false');
    const { POST } = await import('@/app/api/advisor/route');
    return POST;
  },
  beforeTurn(reply) {
    vi.stubGlobal(
      'fetch',
      reply === 'unavailable'
        ? vi.fn().mockRejectedValue(new TypeError('fetch failed'))
        : vi
            .fn()
            .mockResolvedValue(
              provider === 'openai' ? openaiResponse(reply) : geminiResponse(reply),
            ),
    );
  },
};
let provider: Mode = 'local';

/** The same recorded reply in OpenAI's envelope; "none" is OpenAI's spelling of an open question. */
function openaiResponse(reply: ModelReply): Response {
  return Response.json({
    choices: [
      {
        finish_reason: 'stop',
        message: {
          content: JSON.stringify({ ...reply, questionField: reply.questionField ?? 'none' }),
          refusal: null,
        },
      },
    ],
    usage: { prompt_tokens: 1000, completion_tokens: 100 },
  });
}

function geminiResponse(reply: ModelReply): Response {
  return new Response(
    JSON.stringify({
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(reply) }] } }],
    }),
  );
}
