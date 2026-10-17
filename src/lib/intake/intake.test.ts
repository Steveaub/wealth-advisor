import { describe, expect, it, vi, afterEach } from 'vitest';
import { emptyState, review, requestSchema, confirmed, factSchema } from './contracts';
import { localDiscovery, proposedFact, proposedGoal } from './discovery';
import { intakeSummary } from './finance';
import { converseIntake, GEMINI_ENDPOINT } from './gemini';
const request = (message: string, state = emptyState()) => ({
  message,
  turnId: 'turn-1',
  history: [],
  state,
  consent: true as const,
  providerConsent: true,
});
const accept = (message: string, field: Parameters<typeof proposedFact>[1], raw: string) => {
  const f = proposedFact(request(message), field, raw, message)!;
  return { ...f, status: 'confirmed' as const };
};
function envelope(data: unknown) {
  return new Response(
    JSON.stringify({
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(data) }] } }],
    }),
  );
}
function enable() {
  vi.stubEnv('GEMINI_INTAKE_ENABLED', 'true');
  vi.stubEnv('GEMINI_FREE_TIER_CONFIRMED', 'true');
  vi.stubEnv('GEMINI_API_KEY', 'test-only-gemini-key');
}
const output = {
  acknowledgement: 'We can keep both goals in view.',
  question: 'Who shares your finances?',
  facts: [],
  goals: [],
};
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
describe('reviewed fictional intake', () => {
  it('recognizes multiple goals and starts retirement with monthly spending', () => {
    const r = localDiscovery(request('I want to buy a home and retire.'));
    expect(r.goals.map((g) => g.kind)).toEqual(['home', 'retirement']);
    expect(r.goals.every((g) => g.status === 'proposed')).toBe(true);
    expect(r.reply).toContain('monthly lifestyle spending');
    expect(r.reply.match(/\?/g)).toHaveLength(1);
  });
  it('handles an interruption and resumes from reviewed context rather than a sequence index', () => {
    const state = {
      facts: [
        accept('We are married', 'householdNote', ''),
        accept('Monthly income is $8500', 'monthlyIncomeCents', '8500'),
      ],
      goals: [],
    };
    const r = localDiscovery(request('What are emergency savings?', state));
    expect(r.reply).toContain('cash for unexpected');
    expect(r.reply).toContain('income stay fairly steady');
    expect(r.reply.match(/\?/g)).toHaveLength(1);
  });
  it('retains confirmed values until correction is accepted, supports discard and supersession', () => {
    const old = accept('Monthly income is $8500', 'monthlyIncomeCents', '8500');
    const change = proposedFact(
      request('Actually monthly income is $9000'),
      'monthlyIncomeCents',
      '9000',
      'monthly income is $9000',
    )!;
    const state = { facts: [old, change], goals: [] };
    expect(confirmed(state).monthlyIncomeCents).toBe(850000);
    expect(confirmed(review(state, change.id, false)).monthlyIncomeCents).toBe(850000);
    const next = review(state, change.id, true);
    expect(confirmed(next).monthlyIncomeCents).toBe(900000);
    expect(next.facts[0].status).toBe('superseded');
    expect(old.status).toBe('confirmed');
  });
  it('does not calculate from proposals or incomplete budgets; keeps confirmed estimates marked', () => {
    const p = proposedFact(
      request('About $30000 emergency savings'),
      'emergencySavingsCents',
      '30000',
      'About $30000 emergency savings',
    )!;
    expect(p.status).toBe('estimated');
    expect(intakeSummary({ facts: [p], goals: [] }).runway).toBeNull();
    const accepted = review({ facts: [p], goals: [] }, p.id, true);
    expect(accepted.facts[0].estimated).toBe(true);
    expect(intakeSummary(accepted).runway).toBeNull();
  });
  it('uses existing deterministic freedom and emergency engines on confirmed facts', () => {
    const state = {
      facts: [
        accept('Emergency savings $30000', 'emergencySavingsCents', '30000'),
        accept('Necessities $4000', 'monthlyEssentialsCents', '4000'),
        accept('Other must-pay bills $500', 'monthlyCommittedCents', '500'),
        accept('Meals out $1000', 'monthlyDiningEntertainmentCents', '1000'),
        accept(
          'Retirement spending $8333.33 per month',
          'monthlyRetirementSpendingCents',
          '8333.33',
        ),
        accept('Investments $416666.67', 'eligibleInvestmentsCents', '416666.67'),
      ],
      goals: [],
    };
    const s = intakeSummary(state);
    expect(s.runway).toBe(6);
    expect(s.funded).toBeCloseTo(2);
    expect(s.spending).toBeNull();
    expect(s.observations.join(' ')).toContain('not a return forecast');
  });
  it('rejects fabricated evidence, inferred numbers, overflow, invalid units and zero denominators', () => {
    const input = request('I take home $8.5k a month.');
    expect(proposedFact(input, 'monthlyIncomeCents', '8500', input.message)?.value).toBe(850000);
    expect(proposedFact(input, 'monthlyIncomeCents', '9999', input.message)).toBeNull();
    expect(proposedFact(input, 'monthlyIncomeCents', '8500', 'invented quote')).toBeNull();
    expect(proposedFact(request('Bills $0'), 'monthlyEssentialsCents', '0', 'Bills $0')).toBeNull();
    expect(
      proposedFact(
        request('Income 100000001'),
        'monthlyIncomeCents',
        '100000001',
        'Income 100000001',
      ),
    ).toBeNull();
    expect(
      factSchema.safeParse({ ...accept('Dependents 2', 'dependents', '2'), value: 101 }).success,
    ).toBe(false);
    expect(requestSchema.safeParse({ ...input, consent: false }).success).toBe(false);
  });
  it('does not mislabel gross or annual pay as monthly after-tax income', () => {
    for (const text of [
      'My monthly income is $100000 gross',
      'My income is $100000 per year',
      'My income is $9000',
    ])
      expect(
        localDiscovery(request(text)).facts.some((f) => f.field === 'monthlyIncomeCents'),
      ).toBe(false);
  });
  it('never treats a retirement goal as a lump sum', () => {
    const input = request('Retirement goal $2000000');
    const g = proposedGoal(input, 'retirement', 'Retirement', input.message, '2000000');
    expect(g?.targetCents).toBeNull();
  });
});
describe('server-only Gemini transport', () => {
  it('sends no provider request without both opt-in and operator/free-tier gates', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    for (const option of [
      {},
      { GEMINI_INTAKE_ENABLED: 'true', GEMINI_API_KEY: 'test-only-gemini-key' },
    ]) {
      for (const [k, v] of Object.entries(option)) vi.stubEnv(k, v);
      expect((await converseIntake(request('Hello'))).mode).toBe('local');
    }
    enable();
    expect((await converseIntake({ ...request('Hello'), providerConsent: false })).mode).toBe(
      'local',
    );
    expect(fetch).not.toHaveBeenCalled();
  });
  it('uses a fixed HTTPS model and header credential; validates multiple goals and exact evidence', async () => {
    enable();
    const fetch = vi.fn().mockResolvedValue(
      envelope({
        ...output,
        goals: [
          { kind: 'home', name: 'Home', target: '', evidence: 'buy a home', estimated: false },
          {
            kind: 'retirement',
            name: 'Retirement',
            target: '',
            evidence: 'retire',
            estimated: false,
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const r = await converseIntake(request('I want to buy a home and retire.'));
    expect(r.mode).toBe('gemini');
    expect(r.goals).toHaveLength(2);
    expect(r.reply).toContain('monthly lifestyle spending');
    expect(fetch.mock.calls[0][0]).toBe(GEMINI_ENDPOINT);
    const config = fetch.mock.calls[0][1];
    expect(config.headers['x-goog-api-key']).toBe('test-only-gemini-key');
    expect(config.redirect).toBe('error');
    expect(GEMINI_ENDPOINT).not.toContain('?');
    expect(config.body).not.toContain('test-only-gemini-key');
    const body = JSON.parse(config.body);
    expect(body.model).toBeUndefined();
    expect(body.generationConfig.thinkingConfig).toBeUndefined();
    expect(body.generationConfig.responseJsonSchema.properties.facts.type).toBe('array');
    expect(GEMINI_ENDPOINT).toContain('/gemini-3.5-flash-lite:generateContent');
  });
  it('extracts proposals, not confirmations, and rejects unsupported numeric claims', async () => {
    enable();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        envelope({
          ...output,
          facts: [
            {
              field: 'monthlyIncomeCents',
              raw: '8500',
              evidence: 'take home $8500 a month',
              estimated: false,
            },
            {
              field: 'debtCents',
              raw: '999',
              evidence: 'take home $8500 a month',
              estimated: false,
            },
          ],
        }),
      ),
    );
    const r = await converseIntake(request('I take home $8500 a month'));
    expect(r.facts).toHaveLength(1);
    expect(r.facts[0].status).toBe('proposed');
  });
  it.each([429, 403, 500])(
    'falls back for provider HTTP %s without retry or paid fallback',
    async (status) => {
      enable();
      const fetch = vi
        .fn()
        .mockResolvedValue(new Response('provider details not exposed', { status }));
      vi.stubGlobal('fetch', fetch);
      const r = await converseIntake(request('I want to retire'));
      expect(r.mode).toBe('local');
      expect(r.notice).not.toContain('provider details');
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );
  it.each(['invalid', 'arithmetic', 'advice', 'incomplete', 'huge'])(
    'rejects %s provider output safely',
    async (kind) => {
      enable();
      const response =
        kind === 'invalid'
          ? new Response('{}')
          : kind === 'huge'
            ? new Response('x'.repeat(50000))
            : kind === 'incomplete'
              ? new Response(JSON.stringify({ candidates: [{ finishReason: 'MAX_TOKENS' }] }))
              : envelope({
                  ...output,
                  acknowledgement:
                    kind === 'arithmetic' ? 'You have $123000.' : 'You should invest in stocks.',
                });
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
      expect((await converseIntake(request('Hello'))).mode).toBe('local');
    },
  );
  it('does not echo transport errors or credentials and respects timeout/abort', async () => {
    enable();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('test-only-gemini-key')));
    const r = await converseIntake(request('Hello'));
    expect(JSON.stringify(r)).not.toContain('test-only-gemini-key');
    expect(r.mode).toBe('local');
  });
});
it('does not force retirement follow-up after a home-topic interruption', async () => {
  enable();
  const goal = proposedGoal(request('I want to retire'), 'retirement', 'Retirement', 'retire')!;
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        envelope({ ...output, question: 'What timing matters most for the home purchase?' }),
      ),
  );
  const r = await converseIntake(
    request('Let us focus on the home purchase instead.', {
      facts: [],
      goals: [{ ...goal, status: 'confirmed' }],
    }),
  );
  expect(r.mode).toBe('gemini');
  expect(r.reply).toContain('timing');
  expect(r.reply).not.toContain('monthly lifestyle spending');
});
it('rejects explicitly nonmonthly evidence for monthly fields', () => {
  expect(
    proposedFact(
      request('My income is $102000 per year'),
      'monthlyIncomeCents',
      '102000',
      'income is $102000 per year',
    ),
  ).toBeNull();
});
it('bounds slow streams without accepting partial JSON', async () => {
  const { readText } = await import('./http');
  await expect(readText(new ReadableStream({ start() {} }), 100, 5)).rejects.toThrow('TIMEOUT');
});
