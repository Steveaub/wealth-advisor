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
        'requests',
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
    // Fix R1: no maxItems on requests in the sent schema; the app still enforces 3 (below).
    expect(S.properties.requests).not.toHaveProperty('maxItems');
    expect(S.properties.requests.type).toBe('array');
    expect(S.properties.requests.items!.required).toEqual(['type']);
    expect(S.properties.requests.items!.additionalProperties).toBe(false);
    expect(Object.keys(S.properties.requests.items!.properties)).toEqual([
      'type',
      'view',
      'optionId',
      'stepId',
      'evidence',
    ]);
    expect(S.properties.requests.items!.properties.type.enum).toEqual([
      'show',
      'compare',
      'try_amount',
      'choose_option',
      'draft_accept',
      'draft_report',
    ]);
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
      // Fix R1: the sent schema has no limit on requests, but the app still allows only 3.
      { requests: Array.from({ length: 4 }, () => ({ type: 'compare' })) },
      { requests: [{ type: 'compare', notAField: 'x' }] },
      { requests: [{ type: 'transfer_money' }] },
    ]) {
      stubGemini(reply(overrides));
      const result = await converseIntake(request);
      expect(result.mode).toBe('local');
      expect(result.fallbackReason).toBe('schema_mismatch');
    }
  });

  it('a reply with one valid request is still accepted and carries it', async () => {
    stubGemini(reply({ requests: [{ type: 'show', view: 'safety' }] }));
    const result = await converseIntake(request);
    expect(result.mode).toBe('gemini');
    expect(result.requests).toEqual([{ type: 'show', view: 'safety' }]);
  });
});
