import { describe, expect, it, vi } from 'vitest';
import { toAdvisorState } from '@/lib/advisor/state-wire';
import { emptyAppState, type AppState } from '@/lib/state/contracts';
import { derive } from '@/lib/state/derive';
import { createAppReducer, type AppAction } from '@/lib/state/reducer';
import { handBuiltPlan, testDeps } from '@/lib/state/test-helpers';
import {
  accountRole,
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

  it('suggests conservative roles: operating cash, CDs, retirement and HSA stay out of the buckets', async () => {
    const { accounts } = await importSandbox();
    const view = Object.fromEntries(
      accounts.map((a) => [a.name, [accountRole(a), suggestClassification(a)]]),
    );
    expect(view).toEqual({
      'Plaid Checking': ['operating_cash', 'excluded'],
      'Plaid Saving': ['liquid_reserve', 'emergency'],
      'Plaid CD': ['term_deposit', 'excluded'],
      'Plaid Credit Card': ['liability', 'liability'],
      'Plaid Money Market': ['liquid_reserve', 'emergency'],
      'Plaid IRA': ['retirement', 'excluded'],
      'Plaid 401k': ['retirement', 'excluded'],
      'Plaid Student Loan': ['liability', 'liability'],
      'Plaid Mortgage': ['liability', 'liability'],
      'Plaid HSA': ['healthcare_restricted', 'excluded'],
      'Plaid Cash Management': ['liquid_reserve', 'emergency'],
      'Plaid Auto Loan': ['liability', 'liability'],
      'Plaid Home Equity Line of Credit': ['liability', 'liability'],
      'Plaid Business Credit Card': ['liability', 'liability'],
    });
    expect(accountRole({ providerType: 'investment', providerSubtype: 'brokerage' })).toBe(
      'taxable_investment',
    );
    expect(accountRole({ providerType: 'investment', providerSubtype: 'hsa' })).toBe(
      'healthcare_restricted',
    );
    expect(accountRole({ providerType: 'investment', providerSubtype: 'roth 401k' })).toBe(
      'retirement',
    );
    // Missing, partial or unrecognised provider types can only be left out.
    for (const hint of [
      {},
      { providerType: 'depository' },
      { providerType: 'other', providerSubtype: 'savings' },
      { providerType: 'investment', providerSubtype: '529' },
    ])
      expect([accountRole(hint), suggestClassification(hint)]).toEqual(['unknown', 'excluded']);
  });

  it('refuses classifications that would count restricted or illiquid money as available', async () => {
    const { accounts } = await importSandbox();
    const refused: [string, ReviewDecision['classification']][] = [
      ['Plaid Checking', 'emergency'],
      ['Plaid CD', 'emergency'],
      ['Plaid IRA', 'investment'],
      ['Plaid 401k', 'investment'],
      ['Plaid 401k', 'emergency'],
      ['Plaid HSA', 'emergency'],
      ['Plaid HSA', 'investment'],
      ['Plaid Saving', 'investment'],
      ['Plaid Saving', 'liability'],
      ['Plaid Mortgage', 'emergency'],
      ['Plaid Credit Card', 'investment'],
    ];
    for (const [name, classification] of refused)
      expect(() =>
        applyAccountReview(userId, [connection], accounts, [
          { accountId: byName(accounts, name).id, classification },
        ]),
      ).toThrow('not allowed for this account type');
    // Every role can be excluded or sent back to review.
    for (const a of accounts)
      for (const classification of ['excluded', 'unreviewed'] as const)
        expect(() =>
          applyAccountReview(userId, [connection], accounts, [{ accountId: a.id, classification }]),
        ).not.toThrow();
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
      decide(batch.accounts, {}),
    );
    const rec = reconcile(userId, [connection], { ...batch, accounts }, now);
    expect(rec.requiresReview).toBe(false);
    expect(byRow(rec, 'Plaid Checking')).toEqual({ included: false, reason: EXCLUDED });
    // Saving + Money Market + Cash Management. The CD, retirement accounts and HSA are excluded.
    expect(rec.emergencyCashCents).toBe(21_000 + 4_320_000 + 1_206_000);
    for (const name of ['Plaid CD', 'Plaid IRA', 'Plaid 401k', 'Plaid HSA'])
      expect(byRow(rec, name)).toEqual({ included: false, reason: EXCLUDED });
    expect(rec.eligiblePortfolioCents).toBe(0);
    expect(rec.liabilityCents).toBe(
      41_000 + 6_526_200 + 5_630_206 + 2_321_133 + 1_350_050 + 502_000,
    );

    const proposal = proposeImportedFacts(rec, { connectionId: connection.id, now });
    expect(proposal.blocked).toBeUndefined();
    expect(proposal.liabilityCents).toBe(rec.liabilityCents);
    // Retirement money is not proposed as readily accessible investments; liabilities never
    // become a debt fact until there is a debt model.
    expect(proposal.facts.map((f) => [f.field, f.value])).toEqual([
      ['emergencySavings', rec.emergencyCashCents],
    ]);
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
    expect(proposed.ledger.map((f) => f.status)).toEqual(['provisional']);
    expect(derive(proposed).resolution.fields.emergencySavings).toMatchObject({
      state: 'provisional',
    });
    const confirmed = step(proposed, {
      type: 'confirmFacts',
      ids: proposal.facts.map((f) => f.id),
    });
    expect(confirmed.ledger.map((f) => f.status)).toEqual(['confirmed']);
    const fields = derive(confirmed).resolution.fields;
    expect(fields.emergencySavings).toMatchObject({
      state: 'confirmed',
      value: rec.emergencyCashCents,
      sources: ['provider_import'],
    });
    expect(fields.eligibleInvestments).toBeUndefined();
    expect(fields.debtBalance).toBeUndefined();
    // The hosted advisor still refuses provider imports until the real-account gates are met.
    expect(toAdvisorState(confirmed)).toBeNull();
  });

  it('a taxable brokerage account is the only route to eligible investments', async () => {
    const batch = await importSandbox([
      ...sandboxBody(),
      {
        account_id: 'brokerage',
        name: 'Fictional Brokerage',
        type: 'investment',
        subtype: 'brokerage',
        balances: { current: 15000.25, iso_currency_code: 'USD' },
      },
    ]);
    const accounts = applyAccountReview(
      userId,
      [connection],
      batch.accounts,
      decide(batch.accounts, {}),
    );
    const rec = reconcile(userId, [connection], { ...batch, accounts }, now);
    expect(rec.eligiblePortfolioCents).toBe(1_500_025);
    const proposal = proposeImportedFacts(rec, { connectionId: connection.id, now });
    expect(proposal.facts.map((f) => [f.field, f.value])).toEqual([
      ['emergencySavings', 5_547_000],
      ['eligibleInvestments', 1_500_025],
    ]);

    const none = applyAccountReview(
      userId,
      [connection],
      batch.accounts,
      batch.accounts.map((a) => ({ accountId: a.id, classification: 'excluded' as const })),
    );
    const empty = reconcile(userId, [connection], { ...batch, accounts: none }, now);
    expect(proposeImportedFacts(empty, { connectionId: connection.id, now })).toMatchObject({
      facts: [],
      blocked: 'No reviewed savings or investment accounts.',
    });
  });

  it('an imported total replaces a confirmed manual balance; the two are never added', async () => {
    const batch = await importSandbox();
    const accounts = applyAccountReview(
      userId,
      [connection],
      batch.accounts,
      decide(batch.accounts, {}),
    );
    const rec = reconcile(userId, [connection], { ...batch, accounts }, now);
    const { facts } = proposeImportedFacts(rec, { connectionId: connection.id, now });
    const reducer = createAppReducer(testDeps(handBuiltPlan));
    const step = (app: AppState, ...actions: AppAction[]) =>
      actions.reduce(reducer, { app, notices: [], hydrated: true }).app;
    const manual = step(emptyAppState(), {
      type: 'recordManual',
      entries: [
        { field: 'emergencySavings', value: 1_000_000 },
        { field: 'eligibleInvestments', value: 4_000_000 },
      ],
    });
    // While the import is pending, the person's confirmed value stands alone: no sum.
    const pending = step(manual, { type: 'proposeFacts', facts });
    const before = derive(pending).resolution;
    expect(before.fields.emergencySavings).toMatchObject({ state: 'confirmed', value: 1_000_000 });
    expect(before.conflicts.map((c) => [c.field, c.kind])).toEqual([
      ['emergencySavings', 'pending_change'],
    ]);
    // Confirming the import supersedes the manual value instead of adding to it.
    const imported = facts[0].id;
    const after = step(pending, { type: 'confirmFacts', ids: [imported] });
    const fields = derive(after).resolution.fields;
    expect(fields.emergencySavings).toMatchObject({
      state: 'confirmed',
      value: rec.emergencyCashCents,
      factIds: [imported],
      sources: ['provider_import'],
    });
    expect(after.ledger.filter((f) => f.field === 'emergencySavings').map((f) => f.status)).toEqual(
      ['superseded', 'confirmed'],
    );
    // A field the import does not cover keeps the person's own value.
    expect(fields.eligibleInvestments).toMatchObject({ state: 'confirmed', value: 4_000_000 });
  });

  it('stale balances block the proposal instead of producing a partial total', async () => {
    const batch = await importSandbox();
    const accounts = applyAccountReview(
      userId,
      [connection],
      batch.accounts,
      decide(batch.accounts, {}),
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
