import { conversationRequest, discover } from '@/lib/conversation';
export const runtime = 'nodejs';
const MAX_BYTES = 6000;
const WINDOW_MS = 60_000;
// Global per-instance ceiling deliberately does not trust spoofable proxy/IP headers.
let windowStarted = 0;
let requests = 0;
function response(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}
export async function POST(request: Request): Promise<Response> {
  const origin = request.headers.get('origin');
  const url = new URL(request.url);
  // Next may normalize request.url to its bind host. Host retains the browser destination.
  // TLS-terminating deployments must set APP_ORIGIN; never trust arbitrary forwarded headers.
  const expectedOrigin =
    process.env.APP_ORIGIN || `${url.protocol}//${request.headers.get('host') || url.host}`;
  if (!origin || origin !== expectedOrigin)
    return response({ error: 'Same-origin requests required.' }, 403);
  if (
    request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
  )
    return response({ error: 'JSON required.' }, 415);
  const now = Date.now();
  if (now - windowStarted >= WINDOW_MS) {
    windowStarted = now;
    requests = 0;
  }
  if (++requests > 60)
    return response({ error: 'Demo conversation is busy. Try again in a minute.' }, 429);
  if (Number(request.headers.get('content-length')) > MAX_BYTES)
    return response({ error: 'Request too large.' }, 413);
  // Limit actual bytes too; content-length is optional and untrusted.
  const reader = request.body?.getReader();
  if (!reader) return response({ error: 'Message required.' }, 400);
  let bodyTimer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    bodyTimer = setTimeout(() => reject(new Error('BODY_TIMEOUT')), 5000);
  });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await Promise.race([reader.read(), deadline]);
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) {
        await reader.cancel();
        return response({ error: 'Request too large.' }, 413);
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const input = conversationRequest.safeParse(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
    );
    if (!input.success)
      return response(
        { error: 'Provide a fictional message up to 1200 characters and explicit demo consent.' },
        400,
      );
    clearTimeout(bodyTimer);
    // Local-only: this legacy endpoint never calls a model. OpenAI is reached only through the
    // advisor pipeline (/api/advisor) and its consent, spending and hosted-access controls.
    return response(discover(input.data));
  } catch (error) {
    void reader.cancel().catch(() => {});
    if (error instanceof Error && error.message === 'BODY_TIMEOUT')
      return response({ error: 'Request body timed out.' }, 408);
    return response({ error: 'Invalid request.' }, 400);
  } finally {
    clearTimeout(bodyTimer);
  }
}
