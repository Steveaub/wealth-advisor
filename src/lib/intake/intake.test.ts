import { describe, expect, it, vi, afterEach } from 'vitest';
import { emptyState, review, requestSchema, confirmed, factSchema } from './contracts';
import { localDiscovery, proposedFact, proposedGoal, questions } from './discovery';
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
  intent: 'intake',
  intentEvidence: 'I',
  explanation: '',
  questionField: null,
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
        accept('Monthly take-home income is $8500', 'monthlyIncomeCents', '8500'),
      ],
      goals: [],
    };
    const r = localDiscovery(request('What are emergency savings?', state));
    expect(r.reply).toContain('cash for unexpected');
    // PR #65: the money figures come first; necessities is the next one missing.
    expect(r.reply).toContain('necessities each month');
    expect(r.reply.match(/\?/g)).toHaveLength(1);
  });
  it('retains confirmed values until correction is accepted, supports discard and supersession', () => {
    const old = accept('Monthly take-home income is $8500', 'monthlyIncomeCents', '8500');
    const change = proposedFact(
      request('Actually monthly take-home income is $9000'),
      'monthlyIncomeCents',
      '9000',
      'monthly take-home income is $9000',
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
        accept('Necessities $4000 a month', 'monthlyEssentialsCents', '4000'),
        accept('Other must-pay bills $500 a month', 'monthlyCommittedCents', '500'),
        accept('Meals out $1000 a month', 'monthlyDiningEntertainmentCents', '1000'),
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
  it('includes a confirmed separate debt payment in the emergency budget (regression)', () => {
    const facts = [
      accept('Emergency savings $30000', 'emergencySavingsCents', '30000'),
      accept('Necessities $4000 a month', 'monthlyEssentialsCents', '4000'),
      accept('Other must-pay bills $500 a month', 'monthlyCommittedCents', '500'),
      accept('Meals out $1000 a month', 'monthlyDiningEntertainmentCents', '1000'),
      accept('Optional travel $0 a month', 'monthlyDiscretionaryTravelCents', '0'),
      accept('I pay $1000 a month on my card', 'monthlyDebtPaymentCents', '1000'),
    ];
    const treatment = (value: 'separate' | 'included') => ({
      ...facts[0],
      id: `treatment-${value}`,
      field: 'debtPaymentTreatment' as const,
      value,
      evidence: 'fictional',
    });
    // Previously the separate $1,000 was dropped: runway 6.0 instead of 5.0.
    const separate = intakeSummary({ facts: [...facts, treatment('separate')], goals: [] });
    expect(separate.runway).toBe(5);
    expect(separate.spending).toBe(650000);
    expect(separate.observations.join(' ')).toContain('separate debt payments');
    const included = intakeSummary({ facts: [...facts, treatment('included')], goals: [] });
    expect(included.runway).toBe(6);
    expect(included.spending).toBe(550000);
    // Unknown treatment: no runway is shown rather than a possibly overstated one.
    expect(intakeSummary({ facts, goals: [] }).runway).toBeNull();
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
    // The app chooses the follow-up (PR #65 architectural correction): the model's own text is
    // never shown. Retirement starts with monthly spending, as locally, and never a lump sum.
    expect(r.reply).not.toContain('Who shares your finances?');
    expect(r.reply).toContain(questions.monthlyRetirementSpendingCents);
    expect(r.reply).not.toMatch(/nest egg|lump sum/i);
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
  it('removes only the ungrounded arithmetic sentence instead of discarding the turn', async () => {
    enable();
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          envelope({ ...output, acknowledgement: 'Thanks. You have $123000 in total.' }),
        ),
    );
    const r = await converseIntake(request('Hello'));
    expect(r.mode).toBe('gemini');
    expect(r.reply).not.toContain('123000');
    expect(r.reply).toContain('Thanks.');
  });
  it.each(['invalid', 'advice', 'incomplete', 'huge'])(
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
                  intentEvidence: 'Hello',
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
    vi.fn().mockResolvedValue(
      envelope({
        ...output,
        intentEvidence: 'home purchase',
        question: 'What timing matters most for the home purchase?',
      }),
    ),
  );
  const r = await converseIntake(
    request('Let us focus on the home purchase instead.', {
      facts: [],
      goals: [{ ...goal, status: 'confirmed' }],
    }),
  );
  expect(r.mode).toBe('gemini');
  // The app's own next figure is asked, not the model's text, and never retirement spending.
  expect(r.reply).not.toContain('timing');
  expect(r.reply).toContain(questions.monthlyIncomeCents);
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

describe('founder current-finances interruption regression', () => {
  const interruption =
    "Before we talk about retirement, can we focus on my current financial situation? I just told you about my income, expenses, savings, investments, and credit card debt. Based on that information, what can you tell me about how we're managing our money? What concerns you, and what additional information would you need before making recommendations?";
  const repeated =
    'I understand you would like to review your current financial situation, savings, and debts before discussing retirement. What monthly lifestyle spending would you like retirement to cover, in today’s dollars?';
  const history = [
    {
      role: 'user' as const,
      text: 'We take home $8500 monthly, necessities $4000, other must-pay bills $500, meals out $1000, emergency savings $30000, investments $100000, debt balance $8000. Are we managing our money well?',
    },
    {
      role: 'model' as const,
      text: 'What monthly lifestyle spending would you like retirement to cover, in today’s dollars?',
    },
    { role: 'user' as const, text: interruption },
    { role: 'model' as const, text: repeated },
  ];
  const state = {
    facts: [
      accept('Monthly take-home income $8500', 'monthlyIncomeCents', '8500'),
      accept('Necessities $4000 a month', 'monthlyEssentialsCents', '4000'),
      accept('Other must-pay bills $500 a month', 'monthlyCommittedCents', '500'),
      accept('Meals out $1000 a month', 'monthlyDiningEntertainmentCents', '1000'),
      accept('Emergency savings $30000', 'emergencySavingsCents', '30000'),
      accept('Investments $100000', 'eligibleInvestmentsCents', '100000'),
      accept('Debt balance $8000', 'debtCents', '8000'),
    ],
    goals: [proposedGoal(request('I want retirement'), 'retirement', 'Retirement', 'retirement')!],
  };
  function assessment(reply: string) {
    expect(reply).toContain('6.0 months');
    expect(reply).toContain('Investments are separate');
    expect(reply).toContain('Credit card debt may be costly');
    expect(reply).toContain('interest rates');
    expect(reply).toContain('minimum payments');
    expect(reply).toContain('repayment obligations');
    expect(reply).toContain('cash needed soon');
    expect(reply).toContain('savings commitments');
    expect(reply).toContain('not a full recommendation');
    expect(reply).not.toContain('What monthly lifestyle spending');
    expect(reply.match(/\?/g)).toHaveLength(1);
    expect(reply.length).toBeLessThanOrEqual(1800);
  }
  it('answers the exact interruption in local mode, without mistaking household for a house purchase', () => {
    const r = localDiscovery({ ...request(interruption, state), history });
    assessment(r.reply);
    expect(r.reply).not.toContain('purchase');
    expect(r.goals).toEqual([]);
  });
  it.each([
    'What interest rate applies to that debt?',
    'What monthly lifestyle spending would you like retirement to cover, in today’s dollars?',
  ])('keeps the review on today even when Gemini asks: %s', async (question) => {
    enable();
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          envelope({ ...output, intent: 'current_finances', intentEvidence: 'current', question }),
        ),
    );
    const r = await converseIntake({ ...request(interruption, state), history });
    expect(r.mode).toBe('gemini');
    // Gemini's answer is kept; the engine adds the confirmed runway; retirement stays deferred.
    expect(r.reply).toContain('We can keep both goals in view.');
    expect(r.reply).toContain('6.0 months');
    expect(r.reply).not.toContain('What monthly lifestyle spending');
    expect(r.reply).toContain('interest rate');
    expect(r.reply.match(/\?/g)).toHaveLength(1);
    expect(r.facts).toEqual([]);
  });
  it('answers an explicit review during rate limits and retains the retirement goal for an explicit return', async () => {
    enable();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 429 })));
    const r = await converseIntake({ ...request(interruption, state), history });
    expect(r.mode).toBe('local');
    assessment(r.reply);
    const resumed = localDiscovery({ ...request('Let’s return to retirement.', state), history });
    expect(resumed.reply).toContain('What monthly lifestyle spending');
    expect(state.goals).toHaveLength(1);
  });
  it('respects a subsequent emergency-savings question rather than trapping the user in the assessment', () => {
    const r = localDiscovery({ ...request('What are emergency savings?', state), history });
    expect(r.reply).toContain('cash for unexpected costs');
    expect(r.reply).not.toContain('Let’s look at today first');
  });
  it('flags supported overspending but does not call a positive difference freely spendable', () => {
    const travel = accept('Optional travel $0 a month', 'monthlyDiscretionaryTravelCents', '0');
    const negative = {
      ...state,
      facts: [
        ...state.facts.filter((f) => f.field !== 'monthlyIncomeCents'),
        accept('Monthly take-home income $5000', 'monthlyIncomeCents', '5000'),
        travel,
      ],
    };
    expect(localDiscovery(request(interruption, negative)).reply).toContain(
      'spending exceeds take-home income',
    );
    expect(
      localDiscovery(request(interruption, { ...state, facts: [...state.facts, travel] })).reply,
    ).toContain('does not show money is free to spend');
  });
  it('does not calculate from unconfirmed amounts or promote proposals during an assessment', () => {
    const pending = {
      ...state,
      facts: state.facts.map((f) => ({ ...f, status: 'proposed' as const })),
    };
    const before = structuredClone(pending);
    const r = localDiscovery({ ...request(interruption, pending), history });
    expect(r.reply).not.toContain('6.0');
    expect(r.reply).toContain('cannot yet judge');
    expect(r.reply).toContain('used only in figures marked preliminary');
    expect(pending).toEqual(before);
  });
});
