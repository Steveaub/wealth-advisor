import { describe, expect, it, vi } from 'vitest';
import { createDemoImport } from './fixtures';
const now = new Date('2026-10-16T12:00:00Z');
import { readSnapTradeTestAccount } from './snaptrade.server';
describe('SnapTrade normalization and boundaries', () => {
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
