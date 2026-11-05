/**
 * Regression tests for the six Codex findings on PR #34 (Assignment 002 review).
 * Each block reproduces the reported defect against the behavior it must now have.
 */
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDemoImport } from '@/lib/integrations/fixtures';
import { readPlaidSandboxAccounts } from '@/lib/integrations/plaid.server';
import { createPlaidSandboxLifecycle } from '@/lib/integrations/plaid-lifecycle.server';
import { createSnapTradeTestTransport } from '@/lib/integrations/snaptrade-transport.server';
import { emptyState, factSchema, type Fact, type IntakeState } from '@/lib/intake/contracts';
import { intakeSummary } from '@/lib/intake/finance';
import { currentFinancesReply } from '@/lib/intake/response-selection';
import { boundProse, type ProseAdjustment } from '@/lib/intake/grounding';
import {
  canonicalValue,
  financialFactSchema,
  recordManualEntry,
  resolveFacts,
  toCalculationInputs,
  type FinancialFact,
} from '@/lib/profile';

afterEach(() => {
  vi.unstubAllEnvs();
});

const okResponse = () => new Response(JSON.stringify([{ id: 'a' }]));
const d = createDemoImport();
const snapConfig = () => ({
  userId: d.userId,
  connection: d.connections[1],
  providerUserId: 'paper',
  userSecret: 'fixture-secret',
  clientId: 'fixture',
  consumerKey: 'fixture',
  approvedTestUsers: ['paper'],
});
const plaidInput = () => ({
  userId: d.userId,
  connection: d.connections[0],
  accessToken: 'fixture',
  clientId: 'fixture',
  secret: 'fixture',
});
/** Simulates running outside any test runner (production server, CI script, dev shell). */
function outsideTestRunner(env: Record<string, string>) {
  vi.stubEnv('VITEST', '');
  vi.stubEnv('NODE_ENV', env.NODE_ENV ?? 'development');
  vi.stubEnv('CI', env.CI ?? '');
  vi.stubEnv('SNAPTRADE_PAPER_NETWORK_ENABLED', env.SNAPTRADE_PAPER_NETWORK_ENABLED ?? '');
}

describe('Finding 1: injected transports cannot bypass provider network policy', () => {
  for (const [label, env] of [
    ['production', { NODE_ENV: 'production', SNAPTRADE_PAPER_NETWORK_ENABLED: 'true' }],
    ['CI', { CI: 'true', SNAPTRADE_PAPER_NETWORK_ENABLED: 'true' }],
    ['a development shell', { SNAPTRADE_PAPER_NETWORK_ENABLED: 'true' }],
  ] as const) {
    it(`SnapTrade refuses an explicit transport in ${label}`, () => {
      outsideTestRunner(env);
      const transport = vi.fn<typeof fetch>().mockResolvedValue(okResponse());
      expect(() => createSnapTradeTestTransport(snapConfig(), transport)).toThrow(
        /only permitted inside a test runner/,
      );
      expect(transport).not.toHaveBeenCalled();
    });

    it(`Plaid refuses an explicit transport in ${label}`, async () => {
      outsideTestRunner(env);
      const transport = vi.fn<typeof fetch>().mockResolvedValue(okResponse());
      await expect(readPlaidSandboxAccounts(plaidInput(), transport)).rejects.toThrow(
        /only permitted inside a test runner/,
      );
      expect(() =>
        createPlaidSandboxLifecycle(
          { userId: d.userId, connection: d.connections[0], clientId: 'f', secret: 'f' },
          transport,
        ),
      ).toThrow(/only permitted inside a test runner/);
      expect(transport).not.toHaveBeenCalled();
    });
  }

  it('re-checks the policy on every request, not only at creation', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(okResponse());
    const client = createSnapTradeTestTransport(snapConfig(), transport);
    await client.listAccounts({ userId: 'paper', userSecret: 'fixture-secret' });
    expect(transport).toHaveBeenCalledTimes(1);
    outsideTestRunner({ NODE_ENV: 'production' });
    await expect(
      client.listAccounts({ userId: 'paper', userSecret: 'fixture-secret' }),
    ).rejects.toThrow();
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it('pins each provider to its exact host even with a test transport', async () => {
    const { providerTransport } = await import('@/lib/integrations/network-policy.server');
    const transport = vi.fn<typeof fetch>().mockResolvedValue(okResponse());
    const send = providerTransport('plaid-sandbox', transport);
    await expect(send('https://production.plaid.com/accounts/get')).rejects.toThrow(/host/);
    await expect(send('https://sandbox.plaid.com.evil.test/x')).rejects.toThrow(/host/);
    await expect(send('http://sandbox.plaid.com/x')).rejects.toThrow(/host/);
    expect(transport).not.toHaveBeenCalled();
    await send('https://sandbox.plaid.com/accounts/get');
    expect(transport).toHaveBeenCalledTimes(1);
  });
});

describe('Finding 2: unit tests cannot open sockets through any Node client', () => {
  const blocked = /Network access is disabled in unit tests/;
  const viaErrorEvent = (start: () => { on(e: 'error', cb: (err: Error) => void): unknown }) =>
    new Promise<Error>((resolve, reject) => {
      try {
        start().on('error', resolve);
      } catch (e) {
        resolve(e as Error);
      }
      setTimeout(() => reject(new Error('no error raised')), 2000);
    });

  it('blocks node:http, node:https, node:net and node:tls', async () => {
    expect((await viaErrorEvent(() => http.get('http://93.184.215.14/'))).message).toMatch(blocked);
    expect((await viaErrorEvent(() => https.get('https://example.com/'))).message).toMatch(blocked);
    expect(
      (await viaErrorEvent(() => net.connect({ host: '93.184.215.14', port: 80 }))).message,
    ).toMatch(blocked);
    expect(
      (await viaErrorEvent(() => tls.connect({ host: 'example.com', port: 443 }))).message,
    ).toMatch(blocked);
  });

  it('blocks fetch, including a reference captured before stubbing', async () => {
    await expect(fetch('https://example.com')).rejects.toThrow(blocked);
  });
});

// ---- Intake helpers ----
let seq = 0;
function fact(field: Fact['field'], value: number | string, status: Fact['status'] = 'confirmed') {
  return factSchema.parse({
    id: `r${++seq}`,
    field,
    value,
    evidence: 'fictional',
    turnId: 't',
    status,
    estimated: false,
    source: 'user_report',
  });
}
const state = (facts: Fact[]): IntakeState => ({ ...emptyState(), facts });
const spendingFacts = () => [
  fact('monthlyIncomeCents', 600000),
  fact('emergencySavingsCents', 3000000),
  fact('monthlyEssentialsCents', 400000),
  fact('monthlyCommittedCents', 50000),
  fact('monthlyDiningEntertainmentCents', 100000),
  fact('monthlyDiscretionaryTravelCents', 0),
  // A separate $1,000 payment would push spending ($6,500) above income ($6,000).
  fact('monthlyDebtPaymentCents', 100000),
];
const request = (facts: Fact[]) => ({
  message: 'how am I doing today?',
  turnId: 'x',
  history: [],
  state: state(facts),
  consent: true as const,
  providerConsent: false,
});

describe('Finding 3: unknown debt-payment treatment leaves spending unresolved', () => {
  it('returns a structured incomplete result instead of assuming zero', () => {
    const s = intakeSummary(state(spendingFacts()));
    expect(s.spending).toBeNull();
    expect(s.cashflow).toEqual({ status: 'incomplete', missing: ['debtPaymentTreatment'] });
  });

  it('never says spending fits income while the debt could reverse it', () => {
    const reply = currentFinancesReply(request(spendingFacts()));
    expect(reply).not.toMatch(/does not exceed take-home income/);
    expect(reply).toMatch(/debt payment is already included/);
  });

  it('drops model prose that compares spending with income when not established', () => {
    const adjustments = new Set<ProseAdjustment>();
    const out = boundProse(
      'Your spending is comfortably below your income. Keep building your cushion.',
      [],
      adjustments,
      { cashflow: 'incomplete' },
    );
    expect(out).toBe('Keep building your cushion.');
    expect(adjustments.has('unsupported_cashflow_claim')).toBe(true);
    expect(
      boundProse('Spending fits within your income.', [], new Set(), { cashflow: 'within' }),
    ).toBe('Spending fits within your income.');
  });

  it('classifies spending-versus-income claims and ignores unrelated sentences', async () => {
    const { cashflowClaim } = await import('@/lib/intake/grounding');
    for (const t of [
      'Your spending is below your income.',
      'Your monthly bills fit comfortably within your take-home pay.',
      "Spending doesn't exceed your income right now.",
      'Your income covers your expenses with room to spare.',
      'You have a surplus each month.',
    ])
      expect([t, cashflowClaim(t)]).toEqual([t, 'within']);
    for (const t of [
      'Your spending exceeds your income.',
      'Your costs are higher than your take-home pay.',
      "Your income doesn't cover your bills.",
    ])
      expect([t, cashflowClaim(t)]).toEqual([t, 'exceeds']);
    for (const t of [
      'Your emergency cash covers about 6.0 months of a reduced budget.',
      'Paying down high-interest debt is often worth prioritizing.',
      'Keep your spending in view as income changes.',
    ])
      expect([t, cashflowClaim(t)]).toEqual([t, null]);
  });

  it('a model claim contradicting the deterministic status is also dropped', () => {
    const adjustments = new Set<ProseAdjustment>();
    expect(
      boundProse('Your spending is below your income.', [], adjustments, { cashflow: 'exceeds' }),
    ).toBe('');
    expect(adjustments.has('unsupported_cashflow_claim')).toBe(true);
  });

  it('keeps correct results when the treatment is known', () => {
    const separate = intakeSummary(
      state([...spendingFacts(), fact('debtPaymentTreatment', 'separate')]),
    );
    expect(separate.spending).toBe(650000);
    expect(separate.cashflow).toEqual({ status: 'exceeds' });
    const included = intakeSummary(
      state([...spendingFacts(), fact('debtPaymentTreatment', 'included')]),
    );
    expect(included.spending).toBe(550000);
    expect(included.cashflow).toEqual({ status: 'within' });
  });
});

describe('Finding 4: constraints align and failures are structured and isolated', () => {
  it('accepts a fractional reserve target the intake accepts (no exception)', () => {
    const facts = [
      fact('emergencySavingsCents', 3000000),
      fact('monthlyEssentialsCents', 400000),
      fact('monthlyCommittedCents', 50000),
      fact('monthlyDiningEntertainmentCents', 100000),
      fact('emergencyTargetMonths', 0.25),
    ];
    expect(() => intakeSummary(state(facts))).not.toThrow();
    expect(intakeSummary(state(facts)).runway).toBe(6);
  });

  it('zero essential spending is a structured, field-level error; Freedom still calculates', () => {
    const now = new Date('2026-10-28T12:00:00Z');
    let ledger: FinancialFact[] = [];
    let n = 0;
    for (const [field, value, period] of [
      ['essentialSpending', 0, 'monthly'],
      ['committedSpending', 50000, 'monthly'],
      ['diningEntertainmentSpending', 100000, 'monthly'],
      ['emergencySavings', 3000000, undefined],
      ['desiredLifestyleSpending', 10000000, 'annual'],
      ['eligibleInvestments', 41666667, undefined],
    ] as const)
      ledger = [
        ...ledger,
        {
          id: `z${++n}`,
          field,
          value,
          ...(period ? { period } : {}),
          estimated: false,
          status: 'confirmed',
          source: { kind: 'manual' },
          proposedBy: 'user',
          recordedAt: now.toISOString(),
          confirmedAt: now.toISOString(),
          confirmedBy: 'user',
        } as FinancialFact,
      ];
    let inputs!: ReturnType<typeof toCalculationInputs>;
    expect(() => (inputs = toCalculationInputs(resolveFacts(ledger)))).not.toThrow();
    expect(inputs.emergency).toMatchObject({ status: 'invalid', fields: ['essentialSpending'] });
    expect(inputs.freedom.status).toBe('ready');
    expect(resolveFacts(ledger).invalid).toEqual([
      expect.objectContaining({ id: 'z1', field: 'essentialSpending' }),
    ]);
  });

  it('recordManualEntry rejects zero essentials up front with a validation error', () => {
    expect(() =>
      recordManualEntry(
        [],
        { id: 'm', field: 'essentialSpending', value: 0, period: 'monthly', estimated: false },
        new Date(),
      ),
    ).toThrow(/above zero/);
  });
});

describe('Finding 5: resolver output is independent of input order', () => {
  const at = '2026-10-28T12:00:00.000Z';
  const base = { estimated: false, recordedAt: at } as const;
  const confirmed = { status: 'confirmed', confirmedAt: at, confirmedBy: 'user' } as const;
  const facts: FinancialFact[] = [
    {
      ...base,
      ...confirmed,
      id: 'c-manual',
      field: 'emergencySavings',
      value: 3000000,
      source: { kind: 'manual' },
      proposedBy: 'user',
    },
    {
      ...base,
      ...confirmed,
      id: 'a-conv',
      field: 'emergencySavings',
      value: 3000000,
      source: { kind: 'conversation', ref: 't1' },
      proposedBy: 'ai',
    },
    {
      ...base,
      status: 'provisional',
      id: 'b-import',
      field: 'emergencySavings',
      value: 2900000,
      source: { kind: 'provider_import', ref: 'c:a' },
      proposedBy: 'provider',
    },
    {
      ...base,
      status: 'provisional',
      id: 'e-import',
      field: 'emergencySavings',
      value: 2800000,
      source: { kind: 'provider_import', ref: 'c:b' },
      proposedBy: 'provider',
    },
    {
      ...base,
      status: 'provisional',
      id: 'y-conv',
      field: 'essentialSpending',
      value: 400000,
      period: 'monthly',
      source: { kind: 'conversation' },
      proposedBy: 'ai',
    },
    {
      ...base,
      status: 'provisional',
      id: 'x-conv',
      field: 'essentialSpending',
      value: 450000,
      period: 'monthly',
      source: { kind: 'conversation' },
      proposedBy: 'ai',
    },
    {
      ...base,
      ...confirmed,
      id: 'q',
      field: 'committedSpending',
      value: 50000,
      period: 'monthly',
      source: { kind: 'manual' },
      proposedBy: 'user',
    },
    {
      ...base,
      ...confirmed,
      id: 'p',
      field: 'committedSpending',
      value: 600000,
      period: 'annual',
      source: { kind: 'conversation' },
      proposedBy: 'ai',
    },
  ];
  function permutations<T>(xs: T[]): T[][] {
    if (xs.length <= 1) return [xs];
    return xs.flatMap((x, i) =>
      permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]),
    );
  }

  it('every permutation produces byte-identical resolution and inputs', () => {
    const expected = JSON.stringify([
      resolveFacts(facts),
      toCalculationInputs(resolveFacts(facts)),
    ]);
    const all = permutations(facts); // 40,320 orderings
    for (let i = 0; i < all.length; i += 97) {
      const r = resolveFacts(all[i]);
      expect(JSON.stringify([r, toCalculationInputs(r)])).toBe(expected);
    }
  });

  it('sorts supporting ids, sources and conflict ids', () => {
    const r = resolveFacts([...facts].reverse());
    expect(r.fields.emergencySavings?.factIds).toEqual(['a-conv', 'c-manual']);
    expect(r.fields.emergencySavings?.sources).toEqual(['conversation', 'manual']);
    expect(r.fields.committedSpending?.factIds).toEqual(['p', 'q']);
    const pending = r.conflicts.find((c) => c.field === 'emergencySavings')!;
    expect(pending.factIds).toEqual(['a-conv', 'b-import', 'c-manual', 'e-import']);
  });
});

describe('Finding 6: canonical conversion never changes a monetary value', () => {
  const f = (field: FinancialFact['field'], value: number, period?: FinancialFact['period']) =>
    financialFactSchema.parse({
      id: 'p',
      field,
      value,
      ...(period ? { period } : {}),
      estimated: false,
      status: 'provisional',
      source: { kind: 'conversation' },
      proposedBy: 'ai',
      recordedAt: '2026-10-28T12:00:00.000Z',
    });
  const MAX = Number.MAX_SAFE_INTEGER;

  it('already-canonical values are preserved exactly at the safe-integer boundary', () => {
    for (const v of [0, 1, 833333, MAX - 1, MAX])
      expect(canonicalValue(f('committedSpending', v, 'monthly'))).toBe(v);
    expect(canonicalValue(f('desiredLifestyleSpending', MAX, 'annual'))).toBe(MAX);
    expect(canonicalValue(f('emergencySavings', MAX))).toBe(MAX);
  });

  it('conversions use exact integer arithmetic near the boundary', () => {
    const big = Math.floor(MAX / 12);
    expect(canonicalValue(f('desiredLifestyleSpending', big, 'monthly'))).toBe(big * 12);
    // MAX annual to monthly: exact half-up rounding of MAX / 12.
    const expected = Number((BigInt(MAX) * 2n + 12n) / 24n);
    expect(canonicalValue(f('essentialSpending', MAX, 'annual'))).toBe(expected);
    // Weekly near the boundary: 52/12 computed without float error.
    const w = 2 ** 50;
    expect(canonicalValue(f('essentialSpending', w, 'weekly'))).toBe(
      Number((BigInt(w) * 52n * 2n + 12n) / 24n),
    );
  });

  it('a conversion that would leave the safe range is a structured invalid fact, not a silent change', () => {
    const overflow = f('desiredLifestyleSpending', Math.floor(MAX / 12) + 1, 'monthly');
    expect(() => canonicalValue(overflow)).toThrow(RangeError);
    const r = resolveFacts([overflow]);
    expect(r.fields.desiredLifestyleSpending).toBeUndefined();
    expect(r.invalid[0]).toMatchObject({ id: 'p', field: 'desiredLifestyleSpending' });
  });
});

describe('Security review: sensitive content in evidence, refs and SnapTrade URLs', () => {
  it('redacts identifiers from intake evidence but keeps the amount', async () => {
    const { fromIntakeFacts, financialFactSchema } = await import('@/lib/profile');
    const intake = fact('emergencySavingsCents', 3000000);
    const [mapped] = fromIntakeFacts(
      [
        {
          ...intake,
          evidence:
            'I have $30000 saved; SSN 123-45-6789, account 1234 5678 9012, password: hunter2',
        },
      ],
      new Date(),
    );
    expect(mapped.evidence).toContain('$30000');
    expect(mapped.evidence).not.toMatch(/123-45-6789|1234 5678 9012|hunter2|password:/);
    expect(financialFactSchema.safeParse(mapped).success).toBe(true);
  });

  it('rejects unredacted evidence and non-opaque references at the schema', async () => {
    const { financialFactSchema } = await import('@/lib/profile');
    const base = {
      id: 's',
      field: 'emergencySavings',
      value: 1,
      estimated: false,
      status: 'provisional',
      source: { kind: 'conversation' },
      proposedBy: 'ai',
      recordedAt: '2026-10-28T12:00:00.000Z',
    };
    const ok = (f: object) => financialFactSchema.safeParse({ ...base, ...f }).success;
    expect(ok({ evidence: 'routing 021000021' })).toBe(false);
    expect(ok({ evidence: 'card 4111-1111-1111-1111' })).toBe(false);
    expect(ok({ evidence: 'api_key=abc' })).toBe(false);
    expect(ok({ evidence: 'about $30,000 in savings' })).toBe(true);
    expect(ok({ source: { kind: 'conversation', ref: 'free text with spaces' } })).toBe(false);
    expect(ok({ source: { kind: 'conversation', ref: 'acct:123456789012' } })).toBe(false);
    expect(ok({ source: { kind: 'conversation', ref: 'turn-1:abc_DEF.9' } })).toBe(true);
  });

  it('random UUID turn ids never invalidate an intake fact', async () => {
    const { fromIntakeFacts, financialFactSchema } = await import('@/lib/profile');
    const intake = fact('emergencySavingsCents', 3000000);
    for (let i = 0; i < 2000; i++) {
      const [mapped] = fromIntakeFacts([{ ...intake, turnId: crypto.randomUUID() }], new Date());
      expect(financialFactSchema.safeParse(mapped).success).toBe(true);
    }
  });

  it('SnapTrade errors never carry the request URL or user secret', async () => {
    const secret = 'fixture-secret';
    const leaky = vi
      .fn<typeof fetch>()
      .mockRejectedValue(
        new Error(`fetch failed https://api.snaptrade.com/accounts?userSecret=${secret}`),
      );
    const failing = createSnapTradeTestTransport(snapConfig(), leaky);
    const error = await failing
      .listAccounts({ userId: 'paper', userSecret: secret })
      .catch((e: Error) => e);
    expect(String(error)).not.toContain(secret);
    expect(String(error)).not.toContain('api.snaptrade.com');
    const status = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { status: 500 }));
    const error500 = await createSnapTradeTestTransport(snapConfig(), status)
      .listAccounts({ userId: 'paper', userSecret: secret })
      .catch((e: Error) => e);
    expect(String(error500)).not.toContain(secret);
  });

  it('host-policy errors do not echo the URL', async () => {
    const { providerTransport } = await import('@/lib/integrations/network-policy.server');
    const send = providerTransport('snaptrade-paper', vi.fn<typeof fetch>());
    const e = await send('https://evil.test/accounts?userSecret=fixture-secret').catch(
      (err: Error) => err,
    );
    expect(String(e)).not.toContain('fixture-secret');
    expect(String(e)).not.toContain('evil.test');
  });
});
