import { describe, expect, it, vi } from 'vitest';
import { createDemoImport, reconcile, revokeConnection } from './index';
import { readPlaidSandboxAccounts, readPlaidSandboxTransactions } from './plaid.server';
import { readSnapTradeTestAccount } from './snaptrade.server';
const now = new Date('2026-10-16T12:00:00Z');
describe('read-only reconciliation', () => {
  it('keeps emergency reserve distinct and does not count holdings twice', () => {
    const d = createDemoImport(now);
    const r = reconcile(d.userId, d.connections, d.batch, now);
    expect(r.emergencyCashCents).toBe(3000000);
    expect(r.eligiblePortfolioCents).toBe(41666667);
  });
  it('deduplicates same-provider and confirmed cross-provider overlap', () => {
    const d = createDemoImport(now);
    const a = d.batch.accounts[1];
    a.canonicalId = 'confirmed-brokerage';
    d.batch.accounts.push({
      ...a,
      id: 'overlap',
      sourceId: 'other-id',
      provider: 'plaid',
      connectionId: 'demo-bank',
    });
    const r = reconcile(d.userId, d.connections, d.batch, now);
    expect(r.eligiblePortfolioCents).toBe(41666667);
    expect(r.accounts[2].reason).toBe('Duplicate account');
  });
  it.each(['stale', 'missing', 'unreviewed', 'restricted', 'currency', 'negative'] as const)(
    'excludes %s values',
    (issue) => {
      const d = createDemoImport(now);
      const a = d.batch.accounts[1];
      if (issue === 'stale') a.asOf = '2020-01-01';
      if (issue === 'missing') a.balanceCents = null;
      if (issue === 'unreviewed') a.reviewed = false;
      if (issue === 'restricted') a.restricted = true;
      if (issue === 'currency') a.currency = 'EUR';
      if (issue === 'negative') a.balanceCents = -1;
      expect(reconcile(d.userId, d.connections, d.batch, now).eligiblePortfolioCents).toBe(0);
    },
  );
  it('does not return foreign-user metadata and honors revocation', () => {
    const d = createDemoImport(now);
    expect(reconcile('other-user', d.connections, d.batch, now).accounts).toEqual([]);
    d.connections[1] = revokeConnection(d.connections[1], d.userId, now);
    expect(reconcile(d.userId, d.connections, d.batch, now).eligiblePortfolioCents).toBe(0);
    expect(() => revokeConnection(d.connections[0], 'other')).toThrow('Not authorized');
  });
});
describe('provider boundaries', () => {
  function plaid() {
    const d = createDemoImport(now);
    return {
      userId: d.userId,
      connection: d.connections[0],
      accessToken: 'fixture-token',
      clientId: 'fixture-client',
      secret: 'fixture-secret',
    };
  }
  it('uses only Plaid sandbox and quarantines unreviewed imports', async () => {
    const transport = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          accounts: [
            {
              account_id: '1',
              name: 'Test',
              balances: { current: 12.34, iso_currency_code: 'USD' },
              type: 'depository',
            },
          ],
        }),
      ),
    );
    const batch = await readPlaidSandboxAccounts(plaid(), transport);
    expect(transport.mock.calls[0][0]).toBe('https://sandbox.plaid.com/accounts/get');
    expect(batch.accounts[0].balanceCents).toBe(1234);
    expect(batch.accounts[0].reviewed).toBe(false);
  });
  it('rejects foreign users before any network call', async () => {
    const transport = vi.fn<typeof fetch>();
    await expect(
      readPlaidSandboxAccounts({ ...plaid(), userId: 'other' }, transport),
    ).rejects.toThrow('not authorized');
    expect(transport).not.toHaveBeenCalled();
  });
  it('fails closed for missing credentials and provider outages', async () => {
    await expect(readPlaidSandboxAccounts({ ...plaid(), secret: '' })).rejects.toThrow(
      'credentials',
    );
    await expect(
      readPlaidSandboxAccounts(
        plaid(),
        vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 503 })),
      ),
    ).rejects.toThrow('503');
  });
  it('gates SnapTrade test access and normalizes injected SDK data', async () => {
    const d = createDemoImport(now);
    const client = {
      listAccounts: vi
        .fn()
        .mockResolvedValue([{ id: '1', balance: { total: { amount: 100, currency: 'USD' } } }]),
      listPositions: vi
        .fn()
        .mockResolvedValue([{ id: 'p', units: 2, marketValue: 100, currency: 'USD' }]),
    };
    const input = {
      userId: d.userId,
      connection: d.connections[1],
      providerUserId: 'provider-user',
      userSecret: 'fixture',
      approvedTestAccount: false,
    };
    await expect(readSnapTradeTestAccount(input, client)).rejects.toThrow('Approved');
    expect(client.listAccounts).not.toHaveBeenCalled();
    const result = await readSnapTradeTestAccount({ ...input, approvedTestAccount: true }, client);
    expect(result.accounts[0].balanceCents).toBe(10000);
    expect(result.holdings[0].valueCents).toBe(10000);
  });
});

describe('Plaid cursor synchronization', () => {
  it('preserves added/modified/removed records and pagination without conflating pending spending', async () => {
    const d = createDemoImport(now);
    const transport = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          added: [
            {
              transaction_id: 't',
              account_id: 'a',
              amount: -10,
              iso_currency_code: 'USD',
              date: '2026-10-16',
              pending: true,
            },
          ],
          modified: [],
          removed: [{ transaction_id: 'old', account_id: 'a' }],
          next_cursor: 'next',
          has_more: true,
        }),
      ),
    );
    const page = await readPlaidSandboxTransactions(
      {
        userId: d.userId,
        connection: d.connections[0],
        clientId: 'fixture',
        secret: 'fixture',
        accessToken: 'fixture',
        cursor: 'previous',
      },
      transport,
    );
    expect(page.added[0].amountCents).toBe(-1000);
    expect(page.added[0].pending).toBe(true);
    expect(page.removed[0].id).toBe('plaid:old');
    expect(page.nextCursor).toBe('next');
    expect(page.hasMore).toBe(true);
    expect(transport.mock.calls[0][0]).toBe('https://sandbox.plaid.com/transactions/sync');
    expect(JSON.parse(transport.mock.calls[0][1]!.body as string).cursor).toBe('previous');
  });
});

describe('transport and resolved-exclusion hardening', () => {
  it('sets request timeout and no-store and sanitizes underlying network failure', async () => {
    const d = createDemoImport();
    const input = {
      userId: d.userId,
      connection: d.connections[0],
      accessToken: 'fixture',
      clientId: 'fixture',
      secret: 'fixture',
    };
    const failing = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error('sensitive-provider-details'));
    await expect(readPlaidSandboxAccounts(input, failing)).rejects.toThrow(
      'Plaid sandbox transport unavailable',
    );
    expect(failing.mock.calls[0][1]!.cache).toBe('no-store');
    expect(failing.mock.calls[0][1]!.signal).toBeInstanceOf(AbortSignal);
    await expect(readPlaidSandboxTransactions(input, failing)).rejects.toThrow(
      'Plaid sandbox transport unavailable',
    );
  });
  it('permits a reviewed subset after disconnecting another source while preserving exclusion reasons', () => {
    const d = createDemoImport(now);
    d.connections[1] = revokeConnection(d.connections[1], d.userId, now);
    const r = reconcile(d.userId, d.connections, d.batch, now);
    expect(r.requiresReview).toBe(false);
    expect(r.emergencyCashCents).toBe(3000000);
    expect(r.eligiblePortfolioCents).toBe(0);
    expect(r.accounts[1].reason).toBe('Disconnected or unauthorized');
    d.connections[0] = revokeConnection(d.connections[0], d.userId, now);
    expect(reconcile(d.userId, d.connections, d.batch, now).requiresReview).toBe(true);
  });
});
