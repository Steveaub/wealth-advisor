import { vi } from 'vitest';
import type { Driver, ModelReply } from './harness';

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
        : vi.fn().mockResolvedValue(geminiResponse(reply)),
    );
  },
};

function geminiResponse(reply: ModelReply): Response {
  return new Response(
    JSON.stringify({
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(reply) }] } }],
    }),
  );
}
