import { z } from 'zod';
import { conversationRequest, discover, type ConversationResponse } from './index';
const output = z.object({ followUp: z.enum(['income', 'goal', 'spending', 'general']) }).strict();
const followUps = {
  income: 'How predictable does your income feel across the year?',
  goal: 'Which goal matters most to you right now, and why?',
  spending: 'What changed around the time you noticed that spending pattern?',
  general: 'What would you like your money to make possible?',
};
/** Server-only bounded AI: model selects a question; it cannot author claims or numbers. */
export async function converse(
  input: z.infer<typeof conversationRequest>,
): Promise<ConversationResponse> {
  const baseline = discover(input);
  const key = process.env.AI_API_KEY;
  if (
    process.env.AI_FOLLOWUP_ENABLED !== 'true' ||
    !input.aiConsent ||
    !key ||
    !baseline.claims.length
  )
    return baseline;
  try {
    // Only allowlisted categories leave the server, never the raw message or evidence quote.
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      signal: AbortSignal.timeout(8000),
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        max_tokens: 40,
        temperature: 0,
        messages: [
          {
            role: 'system',
            content:
              'Select one follow-up category for a fictional financial discovery conversation. Return only JSON with followUp equal to income, goal, spending, or general. No advice or calculations.',
          },
          {
            role: 'user',
            content: JSON.stringify({ categories: baseline.claims.map((c) => c.field) }),
          },
        ],
        response_format: { type: 'json_object' },
      }),
    });
    if (!response.ok) return baseline;
    const body = await response.text();
    if (body.length > 16000) return baseline;
    const parsed = JSON.parse(body);
    const content = parsed?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || content.length > 200) return baseline;
    const selection = output.safeParse(JSON.parse(content));
    if (!selection.success) return baseline;
    return {
      ...baseline,
      mode: 'ai',
      reply: `${followUps[selection.data.followUp]} Review any proposed notes before accepting them. Financial amounts belong in the reviewed financial form.`,
      notice:
        'AI selected this follow-up question from approved templates. Only category labels were sent to OpenAI with your opt-in; no message, quote, profile, financial amount or provider data was sent. Notes remain unverified self-reports; nothing is saved on this server.',
    };
  } catch {
    return baseline;
  }
}
