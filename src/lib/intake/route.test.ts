import { afterEach, expect, it, vi } from 'vitest';
import { emptyState } from './contracts';
const payload = () => ({
  message: 'I want to buy a home and retire',
  turnId: 't',
  history: [],
  state: emptyState(),
  consent: true,
  providerConsent: false,
});
function request(body = JSON.stringify(payload()), headers: Record<string, string> = {}) {
  return new Request('http://localhost:3000/api/intake', {
    method: 'POST',
    headers: { origin: 'http://localhost:3000', 'content-type': 'application/json', ...headers },
    body,
  });
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
it('requires same-origin JSON and explicit fictional consent', async () => {
  vi.resetModules();
  const { POST } = await import('@/app/api/intake/route');
  expect((await POST(request(undefined, { origin: 'https://other.invalid' }))).status).toBe(403);
  expect((await POST(request(undefined, { 'content-type': 'text/plain' }))).status).toBe(415);
  expect((await POST(request(JSON.stringify({ ...payload(), consent: false })))).status).toBe(400);
});
it('bounds streamed content, invalid JSON and malformed profile facts', async () => {
  vi.resetModules();
  const { POST } = await import('@/app/api/intake/route');
  expect((await POST(request('x'.repeat(48001)))).status).toBe(413);
  expect((await POST(request('{'))).status).toBe(400);
  expect(
    (
      await POST(
        request(
          JSON.stringify({
            ...payload(),
            state: { facts: [{ field: 'monthlyIncomeCents', value: Infinity }], goals: [] },
          }),
        ),
      )
    ).status,
  ).toBe(400);
});
it('blocks credential-like text without echoing it', async () => {
  vi.resetModules();
  const { POST } = await import('@/app/api/intake/route');
  const r = await POST(
    request(JSON.stringify({ ...payload(), message: 'password=not-a-real-password' })),
  );
  expect(r.status).toBe(400);
  expect(await r.text()).not.toContain('not-a-real-password');
});
it('returns honest no-store local fallback and rate limits this process', async () => {
  vi.resetModules();
  const { POST } = await import('@/app/api/intake/route');
  const r = await POST(request());
  expect(r.headers.get('cache-control')).toBe('no-store');
  expect((await r.json()).mode).toBe('local');
  for (let i = 0; i < 19; i++) await POST(request());
  expect((await POST(request())).status).toBe(429);
});
it('caps live OpenAI requests per process and never silently retries', async () => {
  vi.resetModules();
  vi.stubEnv('OPENAI_INTAKE_ENABLED', 'true');
  vi.stubEnv('OPENAI_API_KEY', 'test-only-openai-key');
  vi.stubEnv('OPENAI_MAX_CALLS', '30');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  const fetch = vi
    .fn()
    .mockImplementation(() => Promise.resolve(new Response('limited', { status: 429 })));
  vi.stubGlobal('fetch', fetch);
  vi.spyOn(Date, 'now').mockReturnValue(1000000);
  const { POST } = await import('@/app/api/intake/route');
  for (let i = 0; i < 31; i++) {
    if (i === 20) vi.mocked(Date.now).mockReturnValue(1060001);
    // OpenAI is reachable only from the advisor chat's path.
    const r = request(JSON.stringify({ ...payload(), openaiConsent: true }));
    await POST(new Request(r.url.replace('/api/intake', '/api/advisor'), r));
  }
  expect(fetch).toHaveBeenCalledTimes(30);
  vi.restoreAllMocks();
});
