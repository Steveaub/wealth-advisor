import { describe, expect, it, vi } from 'vitest';
import { toAdvisorState } from '@/lib/advisor/state-wire';
import { emptyAppState, type AppState } from '@/lib/state/contracts';
import { derive } from '@/lib/state/derive';
import { createAppReducer, type AppAction } from '@/lib/state/reducer';
import { handBuiltPlan, testDeps } from '@/lib/state/test-helpers';
import {
  applyAccountReview,
  proposeImportedFacts,
  suggestClassification,
  type ReviewDecision,
} from './account-review';
import type { Account, Connection } from './contracts';
import { readPlaidSandboxAccounts } from './plaid.server';
import { EXCLUDED, reconcile } from './reconcile';

/**
 * Account shapes recorded from a free Plaid Sandbox Item (institution ins_109508, default
 * synthetic user). Names and balances are Plaid's fictional values; ids are replaced.
 */
const SANDBOX_ACCOUNTS = [
  ['Plaid Checking', 'depository', 'checking', 110],
  ['Plaid Saving', 'depository', 'savings', 210],
  ['Plaid CD', 'depository', 'cd', 1000],
  ['Plaid Credit Card', 'credit', 'credit card', 410],
  ['Plaid Money Market', 'depository', 'money market', 43200],
  ['Plaid IRA', 'investment', 'ira', 320.76],
  ['Plaid 401k', 'investment', '401k', 23631.98],
  ['Plaid Student Loan', 'loan', 'student', 65262],
  ['Plaid Mortgage', 'loan', 'mortgage', 56302.06],
  ['Plaid HSA', 'depository', 'hsa', 6009],
  ['Plaid Cash Management', 'depository', 'cash management', 12060],
  ['Plaid Auto Loan', 'loan', 'auto', 23211.33],
  ['Plaid Home Equity Line of Credit', 'loan', 'home equity', 13500.5],
  ['Plaid Business Credit Card', 'credit', 'credit card', 5020],
] as const;

const now = new Date('2026-12-01T12:00:00Z');
const userId = 'sandbox-user';
const connection: Connection = {
  id: 'plaid-sandbox-1',
  userId,
  provider: 'plaid',
  status: 'active',
  consent: ['accounts:read', 'transactions:read'],
  consentedAt: now.toISOString(),
};

async function importSandbox(accounts: unknown[] = sandboxBody()) {
  vi.useFakeTimers({ now, toFake: ['Date'] });
  try {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify({ accounts })));
    return await readPlaidSandboxAccounts(
      { userId, connection, accessToken: 'fixture-token', clientId: 'c', secret: 's' },
      transport,
    );
  } finally {
    vi.useRealTimers();
  }
}
function sandboxBody() {
  return SANDBOX_ACCOUNTS.map(([name, type, subtype, current], i) => ({
    account_id: `acct-${i}`,
    name,
    type,
    subtype,
    balances: { current, iso_currency_code: 'USD' },
  }));
}
const byName = (accounts: Account[], name: string) => accounts.find((a) => a.name === name)!;
/** The person accepts every suggestion and decides the rest explicitly. */
function decide(accounts: Account[], explicit: Record<string, Account['classification']>) {
  return accounts.map((a): ReviewDecision => ({
    accountId: a.id,
    classification: explicit[a.name] ?? suggestClassification(a),
  }));
}

describe('Plaid account review (Sandbox shapes)', () => {
  it('keeps Plaid type/subtype as hints and drops anything that is not a short provider word', async () => {
    const batch = await importSandbox();
    expect(byName(batch.accounts, 'Plaid Saving')).toMatchObject({
      providerType: 'depository',
      providerSubtype: 'savings',
      classification: 'unreviewed',
      reviewed: false,
      restricted: true,
    });
    const odd = await importSandbox([
      {
        account_id: 'x',
        name: 'Odd',
        type: 'Depository <b>',
        subtype: { nested: true },
        balances: { current: 1, iso_currency_code: 'USD' },
      },
      {
        account_id: 'y',
        name: 'Null',
        type: 'depository',
        subtype: null,
        balances: { current: 1 },
      },
    ]);
    expect(odd.accounts[0]).not.toHaveProperty('providerType');
    expect(odd.accounts[0]).not.toHaveProperty('providerSubtype');
    expect(odd.accounts[1].providerType).toBe('depository');
    expect(odd.accounts[1]).not.toHaveProperty('providerSubtype');
  });

  it('suggests a role from type/subtype and leaves checking, HSA and unknowns to the person', async () => {
    const { accounts } = await importSandbox();
    const suggested = Object.fromEntries(accounts.map((a) => [a.name, suggestClassification(a)]));
    expect(suggested).toEqual({
      'Plaid Checking': 'unreviewed',
      'Plaid Saving': 'emergency',
      'Plaid CD': 'emergency',
      'Plaid Credit Card': 'liability',
      'Plaid Money Market': 'emergency',
      'Plaid IRA': 'investment',
      'Plaid 401k': 'investment',
      'Plaid Student Loan': 'liability',
      'Plaid Mortgage': 'liability',
      'Plaid HSA': 'unreviewed',
      'Plaid Cash Management': 'emergency',
      'Plaid Auto Loan': 'liability',
      'Plaid Home Equity Line of Credit': 'liability',
      'Plaid Business Credit Card': 'liability',
    });
    expect(suggestClassification({})).toBe('unreviewed');
    expect(suggestClassification({ providerType: 'depository' })).toBe('unreviewed');
    expect(suggestClassification({ providerType: 'other', providerSubtype: 'savings' })).toBe(
      'unreviewed',
    );
  });

  it('a suggestion alone changes nothing: totals stay empty until the person decides', async () => {
    const { accounts, warnings } = await importSandbox();
    const before = reconcile(
      userId,
      [connection],
      { accounts, holdings: [], transactions: [], warnings },
      now,
    );
    expect(before.requiresReview).toBe(true);
    expect(before.emergencyCashCents + before.eligiblePortfolioCents).toBe(0);
    expect(proposeImportedFacts(before, { connectionId: connection.id, now })).toEqual({
      facts: [],
      liabilityCents: 0,
      blocked: 'Some accounts still need review.',
    });
  });

  it('only the owner can review, only on an active consented connection, once per account', async () => {
    const { accounts } = await importSandbox();
    const saving = byName(accounts, 'Plaid Saving');
    const one = [{ accountId: saving.id, classification: 'emergency' as const }];
    expect(() => applyAccountReview('someone-else', [connection], accounts, one)).toThrow(
      'Account not found',
    );
    expect(() =>
      applyAccountReview(userId, [connection], accounts, [
        { accountId: 'plaid:nope', classification: 'emergency' },
      ]),
    ).toThrow('Account not found');
    expect(() =>
      applyAccountReview(
        userId,
        [{ ...connection, status: 'revoked', consent: [] }],
        accounts,
        one,
      ),
    ).toThrow('not authorized');
    expect(() =>
      applyAccountReview(userId, [{ ...connection, userId: 'someone-else' }], accounts, one),
    ).toThrow('not authorized');
    expect(() => applyAccountReview(userId, [], accounts, one)).toThrow('not authorized');
    expect(() => applyAccountReview(userId, [connection], accounts, [...one, ...one])).toThrow(
      'decided twice',
    );
    expect(() =>
      applyAccountReview(userId, [connection], accounts, [
        { accountId: saving.id, classification: 'spend-it' as never },
      ]),
    ).toThrow('Unsupported');
    // A foreign account in the same list is never touched, even if its id is decided.
    const foreign = { ...saving, id: 'plaid:foreign', userId: 'someone-else' };
    const reviewed = applyAccountReview(userId, [connection], [...accounts, foreign], one);
    expect(reviewed.at(-1)).toBe(foreign);
    expect(byName(reviewed, 'Plaid Saving')).toMatchObject({ reviewed: true, restricted: false });
    expect(byName(reviewed, 'Plaid Checking')).toMatchObject({ reviewed: false, restricted: true });
    // Choosing 'unreviewed' again returns the account to quarantine.
    const back = applyAccountReview(userId, [connection], reviewed, [
      { accountId: saving.id, classification: 'unreviewed' },
    ]);
    expect(byName(back, 'Plaid Saving')).toMatchObject({ reviewed: false, restricted: true });
  });

  it('reviewed totals become provisional advisor facts the person confirms', async () => {
    const batch = await importSandbox();
    const accounts = applyAccountReview(
      userId,
      [connection],
      batch.accounts,
      decide(batch.accounts, { 'Plaid Checking': 'excluded', 'Plaid HSA': 'excluded' }),
    );
    const rec = reconcile(userId, [connection], { ...batch, accounts }, now);
    expect(rec.requiresReview).toBe(false);
    expect(byRow(rec, 'Plaid Checking')).toEqual({ included: false, reason: EXCLUDED });
    // Saving + CD + Money Market + Cash Management.
    expect(rec.emergencyCashCents).toBe(21_000 + 100_000 + 4_320_000 + 1_206_000);
    expect(rec.eligiblePortfolioCents).toBe(32_076 + 2_363_198);
    expect(rec.liabilityCents).toBe(
      41_000 + 6_526_200 + 5_630_206 + 2_321_133 + 1_350_050 + 502_000,
    );

    const proposal = proposeImportedFacts(rec, { connectionId: connection.id, now });
    expect(proposal.blocked).toBeUndefined();
    expect(proposal.liabilityCents).toBe(rec.liabilityCents);
    expect(proposal.facts.map((f) => [f.field, f.value])).toEqual([
      ['emergencySavings', rec.emergencyCashCents],
      ['eligibleInvestments', rec.eligiblePortfolioCents],
    ]);
    // No debt fact until debt treatment is decided (gap 4).
    expect(proposal.facts.some((f) => f.field === 'debtBalance')).toBe(false);
    for (const f of proposal.facts)
      expect(f).toMatchObject({
        proposedBy: 'provider',
        provenance: 'provider_verified',
        source: { kind: 'provider_import', ref: 'connection:plaid-sandbox-1' },
        asOf: now.toISOString(),
      });

    const reducer = createAppReducer(testDeps(handBuiltPlan));
    const step = (app: AppState, ...actions: AppAction[]) =>
      actions.reduce(reducer, { app, notices: [], hydrated: true }).app;
    const proposed = step(emptyAppState(), { type: 'proposeFacts', facts: proposal.facts });
    expect(proposed.ledger.map((f) => f.status)).toEqual(['provisional', 'provisional']);
    expect(derive(proposed).resolution.fields.emergencySavings).toMatchObject({
      state: 'provisional',
    });
    const confirmed = step(proposed, {
      type: 'confirmFacts',
      ids: proposal.facts.map((f) => f.id),
    });
    expect(confirmed.ledger.map((f) => f.status)).toEqual(['confirmed', 'confirmed']);
    const fields = derive(confirmed).resolution.fields;
    expect(fields.emergencySavings).toMatchObject({
      state: 'confirmed',
      value: rec.emergencyCashCents,
      sources: ['provider_import'],
    });
    expect(fields.eligibleInvestments).toMatchObject({
      state: 'confirmed',
      value: rec.eligiblePortfolioCents,
    });
    // The hosted advisor still refuses provider imports until the real-account gates are met.
    expect(toAdvisorState(confirmed)).toBeNull();
  });

  it('proposes nothing for a bucket no reviewed account contributed to', async () => {
    const batch = await importSandbox();
    const accounts = applyAccountReview(
      userId,
      [connection],
      batch.accounts,
      batch.accounts.map((a) => ({
        accountId: a.id,
        classification:
          a.providerType === 'investment' ? ('investment' as const) : ('excluded' as const),
      })),
    );
    const rec = reconcile(userId, [connection], { ...batch, accounts }, now);
    const proposal = proposeImportedFacts(rec, { connectionId: connection.id, now });
    expect(proposal.facts.map((f) => f.field)).toEqual(['eligibleInvestments']);

    const none = applyAccountReview(
      userId,
      [connection],
      batch.accounts,
      batch.accounts.map((a) => ({ accountId: a.id, classification: 'excluded' as const })),
    );
    const empty = reconcile(userId, [connection], { ...batch, accounts: none }, now);
    expect(proposeImportedFacts(empty, { connectionId: connection.id, now }).facts).toEqual([]);
  });

  it('stale balances block the proposal instead of producing a partial total', async () => {
    const batch = await importSandbox();
    const accounts = applyAccountReview(
      userId,
      [connection],
      batch.accounts,
      decide(batch.accounts, { 'Plaid Checking': 'excluded', 'Plaid HSA': 'excluded' }),
    );
    const later = new Date(now.getTime() + 8 * 86_400_000);
    const rec = reconcile(userId, [connection], { ...batch, accounts }, later);
    expect(proposeImportedFacts(rec, { connectionId: connection.id, now: later }).blocked).toBe(
      'Some accounts still need review.',
    );
  });
});

function byRow(rec: ReturnType<typeof reconcile>, name: string) {
  const row = rec.accounts.find((r) => r.account.name === name)!;
  return { included: row.included, reason: row.reason };
}
