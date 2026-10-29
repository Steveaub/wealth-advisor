import { describe, expect, it, vi } from 'vitest';
import { createDemoImport } from './fixtures';
import { approvedSnapTradePaperUsers, providerNetworkBlockReason } from './network-policy.server';
import { readPlaidSandboxAccounts } from './plaid.server';
import { createSnapTradeTestTransport } from './snaptrade-transport.server';

// A developer machine with every flag set, outside tests and CI.
const operator = {
  NODE_ENV: 'development',
  SNAPTRADE_PAPER_NETWORK_ENABLED: 'true',
};

describe('provider network policy', () => {
  it('blocks every provider inside test runners and CI regardless of flags', () => {
    for (const network of ['plaid-sandbox', 'snaptrade-paper'] as const) {
      expect(providerNetworkBlockReason(network, { ...operator, VITEST: 'true' })).toMatch(/test/);
      expect(providerNetworkBlockReason(network, { ...operator, NODE_ENV: 'test' })).toMatch(
        /test/,
      );
      expect(providerNetworkBlockReason(network, { ...operator, CI: 'true' })).toMatch(/CI/);
      expect(providerNetworkBlockReason(network, { ...operator, CI: '1' })).toMatch(/CI/);
    }
  });

  it('keeps SnapTrade (real-account host) off unless explicitly enabled, and never in production', () => {
    expect(providerNetworkBlockReason('snaptrade-paper', { NODE_ENV: 'development' })).toMatch(
      /disabled/,
    );
    expect(
      providerNetworkBlockReason('snaptrade-paper', {
        ...operator,
        SNAPTRADE_PAPER_NETWORK_ENABLED: 'yes',
      }),
    ).toMatch(/disabled/);
    expect(
      providerNetworkBlockReason('snaptrade-paper', { ...operator, NODE_ENV: 'production' }),
    ).toMatch(/production/);
    expect(providerNetworkBlockReason('snaptrade-paper', operator)).toBeNull();
  });

  it('allows the synthetic-only Plaid sandbox host outside tests and CI', () => {
    expect(providerNetworkBlockReason('plaid-sandbox', { NODE_ENV: 'development' })).toBeNull();
  });

  it('parses a server-owned paper allowlist and treats empty as nobody', () => {
    expect(approvedSnapTradePaperUsers({})).toEqual([]);
    expect(approvedSnapTradePaperUsers({ SNAPTRADE_APPROVED_PAPER_USER_IDS: ' a, ,b ' })).toEqual([
      'a',
      'b',
    ]);
  });
});

describe('actual transports under the test runner', () => {
  it('refuses to create a SnapTrade transport on the real network', () => {
    const d = createDemoImport();
    expect(() =>
      createSnapTradeTestTransport({
        userId: d.userId,
        connection: d.connections[1],
        providerUserId: 'paper',
        userSecret: 'fixture',
        clientId: 'fixture',
        consumerKey: 'fixture',
        approvedTestUsers: ['paper'],
      }),
    ).toThrow(/test environments/);
  });

  it('never sends a Plaid request through the default transport, even with credentials', async () => {
    const d = createDemoImport();
    const spy = vi.spyOn(globalThis, 'fetch');
    await expect(
      readPlaidSandboxAccounts({
        userId: d.userId,
        connection: d.connections[0],
        accessToken: 'fixture',
        clientId: 'fixture',
        secret: 'fixture',
      }),
    ).rejects.toThrow('Plaid sandbox transport unavailable');
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('blocks raw fetch for any host in unit tests', async () => {
    await expect(fetch('https://api.snaptrade.com/accounts')).rejects.toThrow(
      /disabled in unit tests/,
    );
  });
});
