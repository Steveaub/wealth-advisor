import { describe, expect, it } from 'vitest';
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
  it('enforces a bounded per-instance request window', async () => {
    let status = 0;
    for (let i = 0; i < 61; i++) status = (await POST(req('{}'))).status;
    expect(status).toBe(429);
  });
});
