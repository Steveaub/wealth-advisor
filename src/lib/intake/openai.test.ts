import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyState, type IntakeRequest } from './contracts';
import {
  converseOpenAI,
  costUsd,
  OPENAI_ENDPOINT,
  OPENAI_RESPONSE_SCHEMA,
  openaiSpentUsd,
  resetOpenAISpendForTests,
} from './openai';

const secret = 'sk-test-only-not-a-real-key-000000000000';
const message = 'We want to buy a home in about three years. What should we look at first?';
const request = (overrides: Partial<IntakeRequest> = {}): IntakeRequest => ({
  message,
  turnId: 't',
  history: [],
  state: emptyState(),
  consent: true,
  providerConsent: false,
  openaiConsent: true,
  ...overrides,
});
const modelReply = (overrides: Record<string, unknown> = {}) => ({
  intent: 'answer_question',
  intentEvidence: 'What should we look at first',
  explanation: 'A home goal usually starts with how much cash you can set aside each month.',
  questionField: 'none',
  acknowledgement: 'A home in about three years is a clear goal.',
  question: 'What comes in each month after tax?',
  facts: [],
  goals: [],
  ...overrides,
});
const completion = (content: unknown, extra: Record<string, unknown> = {}) =>
  Response.json({
    choices: [
      { finish_reason: 'stop', message: { content: JSON.stringify(content), refusal: null } },
    ],
    usage: { prompt_tokens: 4000, completion_tokens: 500 },
    ...extra,
  });

beforeEach(() => {
  resetOpenAISpendForTests();
  vi.stubEnv('OPENAI_INTAKE_ENABLED', 'true');
  vi.stubEnv('OPENAI_API_KEY', secret);
  vi.stubEnv('OPENAI_MODEL', '');
  vi.stubEnv('OPENAI_BUDGET_USD', '');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
const logs = () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  return () => [...warn.mock.calls, ...info.mock.calls].flat().join(' ');
};

describe('OpenAI conversation transport', () => {
  it('sends a strict, unstored, bounded request and returns a labeled OpenAI turn', async () => {
    const logged = logs();
    const fetch = vi.fn().mockResolvedValue(completion(modelReply()));
    vi.stubGlobal('fetch', fetch);
    const r = await converseOpenAI(request());
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe(OPENAI_ENDPOINT);
    expect(init.redirect).toBe('error');
    expect(init.headers.Authorization).toBe(`Bearer ${secret}`);
    const body = JSON.parse(init.body);
    expect(body.model).toBe('gpt-5.4-nano');
    expect(body.store).toBe(false);
    expect(body.max_completion_tokens).toBe(2048);
    expect(body.reasoning_effort).toBe('low');
    expect(body.temperature).toBeUndefined();
    expect(body.response_format.json_schema.strict).toBe(true);
    expect(r.mode).toBe('openai');
    expect(r.notice).toContain('OpenAI gpt-5.4-nano');
    // Private beta: OpenAI prose carries no figures, even ones the person stated.
    expect(r.reply).not.toContain('three years');
    expect(r.reply).toContain('A home goal usually starts');
    expect(JSON.stringify(r)).not.toContain(secret);
    // Logs carry token counts only: no key, no message text.
    expect(logged()).toMatch(/openai usage: in=4000 out=500/);
    expect(logged()).not.toContain(secret);
    expect(logged()).not.toContain('home');
    expect(openaiSpentUsd()).toBeCloseTo(costUsd('gpt-5.4-nano', 4000, 500));
  });

  it('uses a temperature instead of a reasoning effort for non-reasoning models', async () => {
    logs();
    vi.stubEnv('OPENAI_MODEL', 'gpt-4.1-mini');
    const fetch = vi.fn().mockResolvedValue(completion(modelReply()));
    vi.stubGlobal('fetch', fetch);
    await converseOpenAI(request());
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.model).toBe('gpt-4.1-mini');
    expect(body.reasoning_effort).toBeUndefined();
    expect(body.temperature).toBe(0.3);
  });

  it('applies the shared checks: ungrounded figures are removed from model prose', async () => {
    logs();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        completion(
          modelReply({
            explanation:
              'Saving $1,850 a month would get you there. Start with what comes in each month.',
          }),
        ),
      ),
    );
    const r = await converseOpenAI(request());
    expect(r.mode).toBe('openai');
    expect(r.reply).not.toContain('1,850');
  });

  it.each([
    ['OpenAI consent off', { openaiConsent: false }, {}, 'no_provider_consent'],
    [
      'only the Gemini opt-in is given',
      { openaiConsent: false, providerConsent: true },
      {},
      'no_provider_consent',
    ],
    [
      'a saved request has no OpenAI opt-in field',
      { openaiConsent: undefined },
      {},
      'no_provider_consent',
    ],
    ['not enabled', {}, { OPENAI_INTAKE_ENABLED: 'false' }, 'not_configured'],
    ['no key', {}, { OPENAI_API_KEY: '' }, 'not_configured'],
  ])('sends nothing when %s', async (_, overrides, env, reason) => {
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const r = await converseOpenAI(request(overrides));
    expect(fetch).not.toHaveBeenCalled();
    expect(r.mode).toBe('local');
    expect(r.fallbackReason).toBe(reason);
  });

  it.each([
    [401, { error: { code: 'invalid_api_key', message: `bad ${secret}` } }, 'auth_rejected'],
    [429, { error: { code: 'insufficient_quota', message: message } }, 'rate_limited'],
    [400, { error: { code: 'invalid_request', message: message } }, 'bad_request'],
    [500, { error: { message: 'server' } }, 'http_error'],
  ])('maps HTTP %i to a content-free local fallback', async (status, body, reason) => {
    const logged = logs();
    const fetch = vi.fn().mockResolvedValue(Response.json(body, { status }));
    vi.stubGlobal('fetch', fetch);
    const r = await converseOpenAI(request());
    expect(fetch).toHaveBeenCalledTimes(1); // no retry
    expect(r.mode).toBe('local');
    expect(r.fallbackReason).toBe(reason);
    expect(logged()).toContain(`http=${status} body=openai`);
    expect(logged()).not.toContain(secret);
    expect(logged()).not.toContain('three years');
    expect(JSON.stringify(r)).not.toContain(secret);
  });

  it.each([
    [
      'cut off',
      Response.json({
        choices: [{ finish_reason: 'length', message: { content: '{"intent":' } }],
        usage: { prompt_tokens: 10, completion_tokens: 2048 },
      }),
      'incomplete',
    ],
    [
      'refused',
      Response.json({
        choices: [{ finish_reason: 'stop', message: { content: null, refusal: 'No.' } }],
      }),
      'incomplete',
    ],
    ['not JSON', new Response('not json'), 'invalid_json'],
    ['off-schema', completion({ intent: 'intake' }), 'schema_mismatch'],
    [
      'advice',
      completion(modelReply({ explanation: 'You should invest it all now.' })),
      'unsafe_advice',
    ],
  ])('falls back when the reply is %s', async (_, response, reason) => {
    logs();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    const r = await converseOpenAI(request());
    expect(r.mode).toBe('local');
    expect(r.fallbackReason).toBe(reason);
  });

  it('falls back on timeout and counts the worst-case cost', async () => {
    logs();
    const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(timeout));
    const r = await converseOpenAI(request());
    expect(r.fallbackReason).toBe('timeout');
    expect(openaiSpentUsd()).toBeGreaterThan(0);
  });

  it('stops calling once the spending limit would be exceeded', async () => {
    logs();
    vi.stubEnv('OPENAI_BUDGET_USD', '0.01');
    const fetch = vi
      .fn()
      .mockResolvedValue(
        completion(modelReply(), { usage: { prompt_tokens: 40000, completion_tokens: 4000 } }),
      );
    vi.stubGlobal('fetch', fetch);
    expect((await converseOpenAI(request())).mode).toBe('openai');
    const second = await converseOpenAI(request());
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(second.fallbackReason).toBe('budget_cap');
  });

  it('sends a strict-mode schema: every property required, no extra keys or length bounds', () => {
    const text = JSON.stringify(OPENAI_RESPONSE_SCHEMA);
    expect(text).not.toMatch(/"(\$schema|maxLength|minLength|maxItems|minItems)"/);
    const walk = (s: unknown): void => {
      if (Array.isArray(s)) return s.forEach(walk);
      if (!s || typeof s !== 'object') return;
      const o = s as Record<string, unknown>;
      if (o.type === 'object') {
        expect(o.additionalProperties).toBe(false);
        expect([...(o.required as string[])].sort()).toEqual(
          Object.keys(o.properties as object).sort(),
        );
      }
      Object.values(o).forEach(walk);
    };
    walk(OPENAI_RESPONSE_SCHEMA);
  });
});

describe('provider selection in the intake route', () => {
  const post = (path: string) =>
    new Request(`http://localhost:3000${path}`, {
      method: 'POST',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      body: JSON.stringify(request()),
    });

  it('uses OpenAI for the advisor chat only, never for the /intake page', async () => {
    logs();
    vi.resetModules();
    const { POST } = await import('@/app/api/intake/route');
    const fetch = vi.fn().mockResolvedValue(completion(modelReply()));
    vi.stubGlobal('fetch', fetch);
    const page = await (await POST(post('/api/intake'))).json();
    expect(fetch).not.toHaveBeenCalled();
    expect(page.mode).toBe('local');
    const chat = await (await POST(post('/api/advisor'))).json();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe(OPENAI_ENDPOINT);
    expect(chat.mode).toBe('openai');
  });

  it('refuses a message containing an OpenAI-style key before any provider call', async () => {
    vi.resetModules();
    const { POST } = await import('@/app/api/intake/route');
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const r = await POST(
      new Request('http://localhost:3000/api/advisor', {
        method: 'POST',
        headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
        body: JSON.stringify(request({ message: `my key is ${secret}` })),
      }),
    );
    expect(r.status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('advisor endpoint with OpenAI', () => {
  it('returns an OpenAI-labeled advisor turn through every route guard', async () => {
    logs();
    vi.resetModules();
    const { POST } = await import('@/app/api/advisor/route');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(completion(modelReply())));
    const response = await POST(
      new Request('http://localhost:3000/api/advisor', {
        method: 'POST',
        headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
        body: JSON.stringify(request()),
      }),
    );
    expect(response.status).toBe(200);
    const turn = await response.json();
    expect(turn.mode).toBe('openai');
    expect(turn.reply).not.toContain('three years');
    expect(turn.reply).toContain('A home goal usually starts');
  });
});

describe('reply-format diagnostics', () => {
  it('tells the model each length limit strict mode cannot enforce', () => {
    const props = (
      OPENAI_RESPONSE_SCHEMA as { properties: Record<string, { description?: string }> }
    ).properties;
    expect(props.explanation.description).toContain('At most 1000 characters.');
    expect(props.question.description).toContain('At most 220 characters.');
  });

  it('logs which field failed and why, never the text', async () => {
    const logged = logs();
    const long = 'Sizable home-specific wording. '.repeat(40);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(completion(modelReply({ explanation: long, extra: 'leak' }))),
    );
    const r = await converseOpenAI(request());
    expect(r.fallbackReason).toBe('schema_mismatch');
    expect(logged()).toContain('explanation:too_big');
    expect(logged()).not.toMatch(/home-specific|leak|three years/);
  });
});

describe('plain, readable replies', () => {
  it('asks OpenAI for short plain text without internal labels', async () => {
    logs();
    const fetch = vi.fn().mockResolvedValue(completion(modelReply()));
    vi.stubGlobal('fetch', fetch);
    await converseOpenAI(request());
    const system = JSON.parse(fetch.mock.calls[0][1].body).messages[0].content as string;
    expect(system).toContain('Plain text only');
    expect(system).toContain('"blocked"');
    expect(system).toContain('about 80 words');
  });

  it('removes markdown and drops a lead-in whose list item was removed', async () => {
    logs();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        completion(
          modelReply({
            explanation:
              'First, check your **monthly cash flow**. In practice, the order is usually:\n1. Build 3 months of savings.',
          }),
        ),
      ),
    );
    const r = await converseOpenAI(request());
    expect(r.mode).toBe('openai');
    expect(r.reply).toContain('First, check your monthly cash flow.');
    expect(r.reply).not.toMatch(/\*|usually:|3 months/);
  });

  it('keeps a grounded list as plain sentences after its lead-in', async () => {
    logs();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        completion(
          modelReply({
            explanation:
              'The order is usually:\n- Check *monthly* cash flow\n- Then compare home costs',
          }),
        ),
      ),
    );
    const r = await converseOpenAI(request());
    expect(r.reply).toContain(
      'The order is usually: Check monthly cash flow. Then compare home costs.',
    );
  });
});

describe('note diagnostics', () => {
  it('logs proposed and kept notes by field name only, at intake and in the advisor turn', async () => {
    const logged = logs();
    vi.resetModules();
    const { POST } = await import('@/app/api/advisor/route');
    const debt = 'We owe $6,000 on a credit card. Should we pay that down first?';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        completion(
          modelReply({
            intentEvidence: 'Should we pay that down first',
            facts: [
              {
                field: 'debtCents',
                raw: '6000',
                evidence: 'owe $6,000 on a credit card',
                estimated: false,
              },
            ],
          }),
        ),
      ),
    );
    const response = await POST(
      new Request('http://localhost:3000/api/advisor', {
        method: 'POST',
        headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
        body: JSON.stringify(request({ message: debt })),
      }),
    );
    expect(response.status).toBe(200);
    expect(logged()).toContain('[intake] openai facts: proposed=debtCents kept=debtCents');
    expect(logged()).toMatch(/\[advisor\] openai notes shown: facts=\S+ goals=\S+/);
    expect(logged()).not.toMatch(/6,000|6000|credit card/);
  });
});

describe('provider-specific consent (P1)', () => {
  const post = (body: Partial<IntakeRequest>) =>
    new Request('http://localhost:3000/api/advisor', {
      method: 'POST',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      body: JSON.stringify(request(body)),
    });

  it('a Gemini opt-in never authorizes OpenAI: nothing is sent and the local advisor answers', async () => {
    logs();
    vi.resetModules();
    vi.stubEnv('GEMINI_INTAKE_ENABLED', 'true');
    vi.stubEnv('GEMINI_FREE_TIER_CONFIRMED', 'true');
    vi.stubEnv('GEMINI_API_KEY', 'test-only-gemini-key');
    const { POST } = await import('@/app/api/advisor/route');
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const turn = await (await POST(post({ providerConsent: true, openaiConsent: false }))).json();
    expect(fetch).not.toHaveBeenCalled();
    expect(['scripted', 'local']).toContain(turn.mode);
  });

  it('the OpenAI opt-in alone is enough for OpenAI, and only OpenAI is called', async () => {
    logs();
    vi.resetModules();
    const { POST } = await import('@/app/api/advisor/route');
    const fetch = vi.fn().mockResolvedValue(completion(modelReply()));
    vi.stubGlobal('fetch', fetch);
    const turn = await (await POST(post({ providerConsent: false, openaiConsent: true }))).json();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe(OPENAI_ENDPOINT);
    expect(turn.mode).toBe('openai');
  });

  it('withdrawing the OpenAI opt-in stops sending on the next turn', async () => {
    logs();
    vi.resetModules();
    const { POST } = await import('@/app/api/advisor/route');
    const fetch = vi.fn().mockResolvedValue(completion(modelReply()));
    vi.stubGlobal('fetch', fetch);
    expect((await (await POST(post({ openaiConsent: true }))).json()).mode).toBe('openai');
    const after = await (await POST(post({ openaiConsent: false }))).json();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(after.mode).not.toBe('openai');
  });
});
