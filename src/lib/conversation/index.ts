import { z } from 'zod';

export const conversationRequest = z
  .object({
    message: z.string().trim().min(1).max(1200),
    consent: z.literal(true),
    /** Retired AI follow-up opt-in, still accepted from older clients; ignored. */
    aiConsent: z.boolean().optional(),
    correctionOf: z
      .string()
      .regex(/^claim-[a-zA-Z0-9-]{1,60}$/)
      .optional(),
  })
  .strict();
export type Claim = {
  id: string;
  field: 'incomePattern' | 'goal' | 'spendingObservation';
  value: string;
  source: 'user_self_report';
  sourceQuote: string;
  confidence: 'self_report';
  status: 'proposed' | 'supersedes';
  supersedes?: string;
};
export type ConversationResponse = {
  mode: 'demo';
  reply: string;
  claims: Claim[];
  notice: string;
};
const notice =
  'Demo conversation uses deterministic rules, not an AI model. Claims are unverified self-reports for your review; they never change financial inputs. Use fictional details only. Nothing is saved on the server.';

/** Extract only narrow, explicit first-person statements. Never infer amounts or diagnoses. */
export function discover(
  input: z.infer<typeof conversationRequest>,
  id = crypto.randomUUID(),
): ConversationResponse {
  const text = input.message;
  const result: ConversationResponse = { mode: 'demo', reply: '', claims: [], notice };
  if (
    /(ignore\s+(all|previous)|system\s*prompt|developer\s*message|pretend\s+to|\b(api[ _-]?key|password|ssn|social security|access[ _-]?token)\b)/i.test(
      text,
    )
  ) {
    result.reply =
      'Please keep credentials and sensitive identifiers out of this demo. I can help you describe an income pattern or a goal using fictional details.';
    return result;
  }
  // Conservative allowlist: source snippets are retained verbatim, never interpreted as instructions.
  const candidates: Array<[Claim['field'], RegExp, string]> = [
    [
      'goal',
      /\bi (?:do not|don't|no longer) (?:want|hope|plan) to (?:save|retire|build an emergency fund|pay off debt|invest)\b[^.!?\n]{0,120}/i,
      'You stated that this financial goal is not wanted.',
    ],
    [
      'spendingObservation',
      /\bi (?:do not|don't|no longer) (?:spend|dine out|eat out)(?: more)?\b[^.!?\n]{0,120}/i,
      'You report that this spending pattern does not apply; this has not been verified against transactions.',
    ],
    [
      'incomePattern',
      /\b(?:my income (?:is|varies)|i (?:earn|work))\b[^.!?\n]{0,120}\b(?:variable|commission|seasonal|salary|salaried|freelance)\b[^.!?\n]{0,60}/i,
      'You describe your income pattern as potentially relevant to planning.',
    ],
    [
      'goal',
      /\bi (?:want|hope|plan) to (?:save|retire|build an emergency fund|pay off debt|invest)\b[^.!?\n]{0,120}/i,
      'You stated a financial goal.',
    ],
    [
      'spendingObservation',
      /\bi (?:dined|ate) out more (?:after|since)\b[^.!?\n]{0,120}/i,
      'You report increased dining out following an event; this is self-report, not verified behavior or proof of causation.',
    ],
    [
      'spendingObservation',
      /\bi (?:have been |am )?spend(?:ing)? more (?:on|after)\b[^.!?\n]{0,120}/i,
      'You report increased spending; this has not been verified against transactions.',
    ],
  ];
  for (const [field, pattern, value] of candidates) {
    const quote = text.match(pattern)?.[0];
    if (!quote || result.claims.some((claim) => claim.field === field)) continue;
    // A correction is a single reviewable replacement, never a blanket rewrite.
    result.claims.push({
      id: `claim-${id}-${result.claims.length}`,
      field,
      value,
      source: 'user_self_report',
      sourceQuote: quote,
      confidence: 'self_report',
      status: input.correctionOf ? 'supersedes' : 'proposed',
      ...(input.correctionOf ? { supersedes: input.correctionOf } : {}),
    });
    if (input.correctionOf) break;
  }
  result.reply = result.claims.length
    ? 'Please review the proposed note below. You can accept, correct, or discard it. What would make this goal or income pattern easier to plan around? Enter amounts separately in the reviewed financial form.'
    : input.correctionOf
      ? 'I could not confidently extract a replacement. Your existing note stays unchanged. Try “My income is variable” or “I want to build an emergency fund.”'
      : 'What would you like your money to make possible? You can describe a goal or say “My income is variable.” This demo cannot answer investment questions or calculate financial results in chat.';
  return result;
}

/** Client-side review only. A correction must target a note already held by this user. */
export function acceptClaim(current: Claim[], proposal: Claim): Claim[] {
  if (proposal.supersedes && !current.some((c) => c.id === proposal.supersedes)) return current;
  return [...current.filter((c) => c.id !== proposal.id && c.id !== proposal.supersedes), proposal];
}
export function discardClaim(current: Claim[], id: string): Claim[] {
  return current.filter((c) => c.id !== id);
}
