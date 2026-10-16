import { describe, expect, it, vi } from 'vitest';
import { createDemoImport } from './fixtures';
const now = new Date('2026-10-16T12:00:00Z');
import { readPlaidSandboxAccounts, readPlaidSandboxTransactions } from './plaid.server';
describe('Plaid normalization and boundaries', () => {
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
});
