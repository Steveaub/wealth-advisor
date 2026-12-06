import { advisorTurn } from '@/lib/advisor/turn';
import { requestSchema, responseSchema } from '@/lib/intake/contracts';
import { POST as intake } from '../intake/route';

export const runtime = 'nodejs';

/**
 * The advisor endpoint. Every guard (same origin, JSON, size, rate limit, consent, credential
 * patterns, OpenAI enablement and call cap) runs in the intake route unchanged; this route only
 * decides which answer the person sees and labels it truthfully.
 */
export async function POST(request: Request) {
  const copy = request.clone();
  const response = await intake(request);
  if (!response.ok) return response;
  const body = requestSchema.parse(JSON.parse(await copy.text()));
  const turn = advisorTurn(responseSchema.parse(await response.json()), body);
  return Response.json(turn, {
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}
