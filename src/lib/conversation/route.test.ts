import { describe, expect, it, vi } from 'vitest';
import { POST } from '../../app/api/conversation/route';
function req(body: string, origin = 'https://example.test') {
  return new Request('https://example.test/api/conversation', {
    method: 'POST',
    headers: { origin: origin, 'content-type': 'application/json' },
    body,
  });
}
describe('conversation API boundary', () => {
  it('rejects cross-origin, malformed, oversized and non-consenting requests', async () => {
    expect((await POST(req('{}', 'https://evil.test'))).status).toBe(403);
    expect((await POST(req('{'))).status).toBe(400);
    expect((await POST(req('x'.repeat(6001)))).status).toBe(413);
    expect((await POST(req(JSON.stringify({ message: 'Hello', consent: false })))).status).toBe(
      400,
    );
  });
  it('requires an Origin and actual JSON media type; enforces actual bytes despite forged length', async () => {
    const noOrigin = new Request('https://example.test/api/conversation', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    expect((await POST(noOrigin)).status).toBe(403);
    const wrongType = req('{}');
    wrongType.headers.set('content-type', 'application/json-evil');
    expect((await POST(wrongType)).status).toBe(415);
    const forged = req('x'.repeat(6001));
    forged.headers.set('content-length', '1');
    expect((await POST(forged)).status).toBe(413);
  });
  it('returns honest demo provenance and disables caching', async () => {
    const r = await POST(req(JSON.stringify({ message: 'My income is variable', consent: true })));
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(await r.json()).toMatchObject({
      mode: 'demo',
      claims: [{ source: 'user_self_report' }],
    });
  });
  it('accepts the browser Host when Next normalizes the internal URL, but rejects another origin', async () => {
    const request = new Request('http://0.0.0.0:3000/api/conversation', {
      method: 'POST',
      headers: {
        host: '127.0.0.1:3000',
        origin: 'http://127.0.0.1:3000',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ message: 'My income is variable', consent: true }),
    });
    expect((await POST(request)).status).toBe(200);
    request.headers.set('origin', 'http://evil.test');
    expect((await POST(request)).status).toBe(403);
  });
  it('honors the explicit public origin behind TLS termination', async () => {
    vi.stubEnv('APP_ORIGIN', 'https://public.example.test');
    try {
      const request = req(
        JSON.stringify({ message: 'Hello', consent: true }),
        'https://public.example.test',
      );
      expect((await POST(request)).status).toBe(200);
      expect((await POST(req('{}'))).status).toBe(403);
    } finally {
      vi.unstubAllEnvs();
    }
  });
  it('bounds an unfinished request body without retaining its stream', async () => {
    vi.useFakeTimers();
    try {
      const stream = new ReadableStream<Uint8Array>({ start() {} });
      const request = new Request('https://example.test/api/conversation', {
        method: 'POST',
        headers: { origin: 'https://example.test', 'content-type': 'application/json' },
        body: stream,
        duplex: 'half',
      } as RequestInit);
      const pending = POST(request);
      await vi.advanceTimersByTimeAsync(5001);
      expect((await pending).status).toBe(408);
    } finally {
      vi.useRealTimers();
    }
  });
  it('enforces a bounded per-instance request window', async () => {
    let status = 0;
    for (let i = 0; i < 61; i++) status = (await POST(req('{}'))).status;
    expect(status).toBe(429);
  });
});

describe('legacy endpoint is local-only (Codex finding 3)', () => {
  it('never calls OpenAI, whatever the old settings, the new OpenAI settings or the opt-in', async () => {
    vi.stubEnv('AI_FOLLOWUP_ENABLED', 'true');
    vi.stubEnv('AI_API_KEY', 'test-only-legacy-key');
    vi.stubEnv('OPENAI_INTAKE_ENABLED', 'true');
    vi.stubEnv('OPENAI_API_KEY', 'test-only-openai-key');
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    vi.resetModules();
    const { POST } = await import('@/app/api/conversation/route');
    for (const aiConsent of [undefined, false, true]) {
      const r = await POST(
        new Request('http://localhost:3000/api/conversation', {
          method: 'POST',
          headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
          body: JSON.stringify({ message: 'My income is variable.', consent: true, aiConsent }),
        }),
      );
      expect(r.status).toBe(200);
      const body = await r.json();
      expect(body.mode).toBe('demo');
      expect(body.claims.length).toBeGreaterThan(0);
    }
    expect(fetcher).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
});
