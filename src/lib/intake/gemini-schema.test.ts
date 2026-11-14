import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyState } from './contracts';
import { converseIntake, GEMINI_RESPONSE_SCHEMA, geminiSchema } from './gemini';

/**
 * The structured-output request for gemini-3.5-flash-lite, checked offline (no network): the
 * documented nullable form, no $schema, no temperature, and the same response contract as
 * before. A live 400 INVALID_ARGUMENT at 6b013e3 led here.
 */

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type Schema = { [k: string]: unknown };
const walk = (node: unknown, visit: (n: Schema) => void): void => {
  if (Array.isArray(node)) return node.forEach((n) => walk(n, visit));
  if (typeof node !== 'object' || node === null) return;
  visit(node as Schema);
  Object.values(node).forEach((v) => walk(v, visit));
};
const S = GEMINI_RESPONSE_SCHEMA as {
  properties: Record<string, Schema & { items?: Schema & { properties: Record<string, Schema> } }>;
  required: string[];
};

const MESSAGE = 'In this fictional example I take home $8500 a month.';
const request = {
  message: MESSAGE,
  turnId: 'turn_schema',
  history: [],
  state: emptyState(),
  consent: true as const,
  providerConsent: true,
};
const reply = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    intent: 'intake',
    intentEvidence: 'I take home $8500 a month',
    explanation: '',
    questionField: null,
    acknowledgement: 'Thanks for sharing that.',
    question: 'What are your essential monthly costs?',
    facts: [
      {
        field: 'monthlyIncomeCents',
        raw: '$8500',
        evidence: 'take home $8500 a month',
        estimated: false,
      },
    ],
    goals: [],
    ...overrides,
  });
function stubGemini(text: string) {
  vi.stubEnv('GEMINI_INTAKE_ENABLED', 'true');
  vi.stubEnv('GEMINI_FREE_TIER_CONFIRMED', 'true');
  vi.stubEnv('GEMINI_API_KEY', 'test-only-gemini-key');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const fetch = vi
    .fn()
    .mockResolvedValue(
      new Response(
        JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }] }),
      ),
    );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

describe('the Gemini response schema uses only the documented forms', () => {
  it('has no $schema keyword and no anyOf with a separate null branch', () => {
    walk(GEMINI_RESPONSE_SCHEMA, (n) => {
      expect(n).not.toHaveProperty('$schema');
      if (Array.isArray(n.anyOf))
        expect(n.anyOf.some((b) => (b as Schema).type === 'null')).toBe(false);
    });
  });

  it('writes the nullable questionField as a type list, with null among its enum values', () => {
    const q = S.properties.questionField;
    expect(q.type).toEqual(['string', 'null']);
    expect(q.enum).toContain(null);
    expect(q.enum).toContain('monthlyIncomeCents');
    expect((q.enum as unknown[]).filter((v) => v !== null)).toHaveLength(18);
    expect(q).not.toHaveProperty('anyOf');
  });

  it('keeps every property, required field, enum and array limit', () => {
    expect(Object.keys(S.properties).sort()).toEqual(
      [
        'acknowledgement',
        'explanation',
        'facts',
        'goals',
        'intent',
        'intentEvidence',
        'question',
        'questionField',
      ].sort(),
    );
    expect(S.required.sort()).toEqual(
      [
        'acknowledgement',
        'explanation',
        'facts',
        'goals',
        'intent',
        'intentEvidence',
        'question',
        'questionField',
      ].sort(),
    );
    expect(S.properties.intent.enum).toEqual([
      'intake',
      'current_finances',
      'answer_question',
      'resume_intake',
    ]);
    expect(S.properties.facts.maxItems).toBe(15);
    expect(S.properties.goals.maxItems).toBe(8);
    expect(S.properties.facts.items!.properties.field.enum).toHaveLength(18);
    expect(S.properties.facts.items!.required).toEqual(['field', 'raw', 'evidence', 'estimated']);
    expect(S.properties.facts.items!.additionalProperties).toBe(false);
    expect(S.properties.goals.items!.properties.kind.enum).toEqual([
      'home',
      'education',
      'travel',
      'vehicle',
      'retirement',
      'custom',
    ]);
  });

  it('asks the model for no action requests, and has no optional property anywhere', () => {
    expect(S.properties).not.toHaveProperty('requests');
    walk(GEMINI_RESPONSE_SCHEMA, (n) => {
      if (n.type === 'object' && n.properties)
        expect(Object.keys(n.properties as object).sort()).toEqual(
          [...((n.required as string[]) ?? [])].sort(),
        );
    });
    expect(JSON.stringify(GEMINI_RESPONSE_SCHEMA)).not.toMatch(/draft_accept|draft_report/);
  });

  it('rewrites only a two-branch type-plus-null anyOf; leaves anything else alone', () => {
    expect(geminiSchema({ $schema: 'x', anyOf: [{ type: 'integer' }, { type: 'null' }] })).toEqual({
      type: ['integer', 'null'],
    });
    const union = { anyOf: [{ type: 'string' }, { type: 'number' }] };
    expect(geminiSchema(union)).toEqual(union);
  });
});

describe('the generation request', () => {
  it('sends no temperature, and the converted schema', async () => {
    const fetch = stubGemini(reply());
    await converseIntake(request);
    const body = JSON.parse(String(fetch.mock.calls[0][1].body));
    expect(body.generationConfig).not.toHaveProperty('temperature');
    expect(body.generationConfig).toMatchObject({
      maxOutputTokens: 2048,
      responseMimeType: 'application/json',
    });
    expect(body.generationConfig.responseJsonSchema).toEqual(GEMINI_RESPONSE_SCHEMA);
    expect(body.generationConfig.responseJsonSchema).not.toHaveProperty('$schema');
  });

  it('a reply with questionField null still passes the app’s own validation', async () => {
    stubGemini(reply());
    const result = await converseIntake(request);
    expect(result.mode).toBe('gemini');
    expect(result.facts.find((f) => f.field === 'monthlyIncomeCents')?.value).toBe(850_000);
  });

  it('the app’s validation is unchanged: 16 facts or an unknown field is still refused', async () => {
    const fact = {
      field: 'monthlyIncomeCents',
      raw: '$8500',
      evidence: 'take home $8500 a month',
      estimated: false,
    };
    for (const overrides of [
      { facts: Array.from({ length: 16 }, () => fact) },
      { questionField: 'notAField' },
      { extra: 'not in the schema' },
    ]) {
      stubGemini(reply(overrides));
      const result = await converseIntake(request);
      expect(result.mode).toBe('local');
      expect(result.fallbackReason).toBe('schema_mismatch');
    }
  });

  it('a reply carrying requests is accepted, but its requests are dropped, never forwarded', async () => {
    for (const requests of [
      [{ type: 'draft_accept', stepId: 'planned:reserve' }],
      [{ type: 'transfer_money' }],
      Array.from({ length: 9 }, () => ({ type: 'compare' })),
    ]) {
      stubGemini(reply({ requests }));
      const result = await converseIntake(request);
      expect(result.mode).toBe('gemini');
      expect(result).not.toHaveProperty('requests');
    }
  });

  it('the instruction to the model no longer describes action requests', async () => {
    const fetch = stubGemini(reply());
    await converseIntake(request);
    const body = JSON.parse(String(fetch.mock.calls[0][1].body));
    const system = body.systemInstruction.parts[0].text as string;
    expect(system).not.toMatch(/draft_accept|draft_report|try_amount|choose_option|requests \[/);
    expect(system).toMatch(/only through the person's own clicks/);
    expect(system).toMatch(/never say a step was accepted or a contribution recorded/);
  });
});
