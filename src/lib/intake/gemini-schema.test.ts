import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyState } from './contracts';
import { proposedFact, questions } from './discovery';
import { converseIntake, GEMINI_RESPONSE_SCHEMA, geminiSchema, NO_QUESTION_FIELD } from './gemini';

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

  it('sends questionField as a plain string enum: the 18 fields plus "none", never null', () => {
    const q = S.properties.questionField;
    expect(q.type).toBe('string');
    expect(q.enum).toHaveLength(19);
    expect(q.enum).toContain('monthlyIncomeCents');
    expect(q.enum).toContain(NO_QUESTION_FIELD);
    expect(q.enum).not.toContain(null);
    expect(q).not.toHaveProperty('anyOf');
  });

  it('has no null type, nullable enum or anyOf anywhere (Gemini rejects them: 400)', () => {
    walk(GEMINI_RESPONSE_SCHEMA, (n) => {
      expect(n.type).not.toBe('null');
      if (Array.isArray(n.type)) expect(n.type).not.toContain('null');
      if (Array.isArray(n.enum)) expect(n.enum).not.toContain(null);
      expect(n).not.toHaveProperty('anyOf');
    });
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
    // Fix B: no array bounds are sent (Google expands each bounded position; the schema hit
    // its complexity limit). The app still enforces 15 facts and 8 goals on every reply.
    expect(S.properties.facts.type).toBe('array');
    expect(S.properties.goals.type).toBe('array');
    walk(GEMINI_RESPONSE_SCHEMA, (n) => expect(n).not.toHaveProperty('maxItems'));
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

  it('"none" is read as no suggestion; a real field is a suggestion; anything else is refused', async () => {
    // Income is already on record. The app chooses the question (PR #65 architectural
    // correction): the model's own text is never shown. With "none" the app's next missing
    // figure is asked; a suggestion of the income already on record is never asked again.
    const income = proposedFact(
      { ...request, message: 'We take home $8,500 a month' },
      'monthlyIncomeCents',
      '$8,500',
      'take home $8,500 a month',
    )!;
    const known = {
      ...request,
      state: { facts: [{ ...income, status: 'confirmed' as const }], goals: [] },
    };
    const question = 'How do you feel about your pay each month?';

    stubGemini(reply({ questionField: NO_QUESTION_FIELD, question, facts: [] }));
    const open = await converseIntake(known);
    expect(open.mode).toBe('gemini');
    expect(open.reply).not.toContain(question);
    expect(open.reply).toContain(questions.monthlyEssentialsCents);

    stubGemini(reply({ questionField: 'monthlyIncomeCents', question, facts: [] }));
    const repeated = await converseIntake(known);
    expect(repeated.mode).toBe('gemini');
    expect(repeated.reply).not.toContain(question);
    expect(repeated.reply).not.toContain(questions.monthlyIncomeCents);
    expect(repeated.reply).toContain(questions.monthlyEssentialsCents);

    for (const questionField of ['None', 'nothing', '']) {
      stubGemini(reply({ questionField }));
      const result = await converseIntake(request);
      expect(result.fallbackReason).toBe('schema_mismatch');
    }
  });

  it('the instruction asks for "none", not null, for an open question', async () => {
    const fetch = stubGemini(reply());
    await converseIntake(request);
    const system = JSON.parse(String(fetch.mock.calls[0][1].body)).systemInstruction.parts[0]
      .text as string;
    expect(system).toContain('or "none" for an open question');
    expect(system).not.toMatch(/or null for an open question/);
  });

  it('a reply with questionField null still passes the app’s own validation', async () => {
    stubGemini(reply());
    const result = await converseIntake(request);
    expect(result.mode).toBe('gemini');
    expect(result.facts.find((f) => f.field === 'monthlyIncomeCents')?.value).toBe(850_000);
  });

  const fact = {
    field: 'monthlyIncomeCents',
    raw: '$8500',
    evidence: 'take home $8500 a month',
    estimated: false,
  };
  const goal = {
    kind: 'home',
    name: 'Buy a home',
    target: '',
    evidence: 'fictional',
    estimated: false,
  };

  it('the app’s validation is unchanged: 16 facts, 9 goals or an unknown field is refused', async () => {
    for (const overrides of [
      { facts: Array.from({ length: 16 }, () => fact) },
      { goals: Array.from({ length: 9 }, () => goal) },
      { questionField: 'notAField' },
      { extra: 'not in the schema' },
    ]) {
      stubGemini(reply(overrides));
      const result = await converseIntake(request);
      expect(result.mode).toBe('local');
      expect(result.fallbackReason).toBe('schema_mismatch');
    }
  });

  it('fix B: exactly 15 facts and 8 goals are still accepted', async () => {
    stubGemini(
      reply({
        facts: Array.from({ length: 15 }, () => fact),
        goals: Array.from({ length: 8 }, () => goal),
      }),
    );
    expect((await converseIntake(request)).mode).toBe('gemini');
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
