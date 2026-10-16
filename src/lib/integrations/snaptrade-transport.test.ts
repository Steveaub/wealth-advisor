import { createHmac } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createDemoImport, reconcile } from './index';
import { createSnapTradeTestTransport, signSnapTradeGet } from './snaptrade-transport.server';
it('matches authoritative official GET signing example including URI-encoded key', () => {
  const message = '{"content":null,"path":"/accounts","query":"timestamp=1700000000"}';
  expect(signSnapTradeGet('/accounts', 'timestamp=1700000000', 'consumer_key')).toBe(
    createHmac('sha256', 'consumer_key').update(message).digest('base64'),
  );
  expect(signSnapTradeGet('/accounts', '', 'key space')).toBe(
    createHmac('sha256', 'key%20space')
      .update('{"content":null,"path":"/accounts","query":""}')
      .digest('base64'),
  );
});
it('makes signed read-only official requests only for approved provider test users', async () => {
  const d = createDemoImport();
  const config = {
    userId: d.userId,
    connection: d.connections[1],
    providerUserId: 'test-user',
    userSecret: 'fixture',
    clientId: 'fixture',
    consumerKey: 'fixture',
    approvedTestUsers: [] as string[],
  };
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      new Response(
        JSON.stringify([{ id: 'a', balance: { total: { amount: 20, currency: 'USD' } } }]),
      ),
    );
  const client = createSnapTradeTestTransport(config, transport, () => 1700000000000);
  await expect(client.listAccounts({ userId: 'test-user', userSecret: 'fixture' })).rejects.toThrow(
    'entitlement',
  );
  expect(transport).not.toHaveBeenCalled();
  config.approvedTestUsers.push('test-user');
  await client.listAccounts({ userId: 'test-user', userSecret: 'fixture' });
  const [url, options] = transport.mock.calls[0];
  expect(String(url)).toContain('https://api.snaptrade.com/accounts?');
  expect(options!.method).toBe('GET');
  expect((options!.headers as Record<string, string>).Signature).toBe(
    signSnapTradeGet('/accounts', new URL(String(url)).search.slice(1), 'fixture'),
  );
  await expect(
    client.listPositions({ userId: 'test-user', userSecret: 'fixture', accountId: 'foreign' }),
  ).rejects.toThrow('authorized');
});
it('dedupes source identity even when only one record has canonical mapping and excludes conflicting mappings', () => {
  const now = new Date();
  const d = createDemoImport(now);
  const a = d.batch.accounts[1];
  a.canonicalId = 'confirmed';
  d.batch.accounts.push({ ...a, id: 'again', canonicalId: undefined });
  expect(reconcile(d.userId, d.connections, d.batch, now).eligiblePortfolioCents).toBe(41666667);
  d.batch.accounts[2].canonicalId = 'confirmed';
  d.batch.accounts[2].classification = 'emergency';
  const r = reconcile(d.userId, d.connections, d.batch, now);
  expect(r.eligiblePortfolioCents).toBe(0);
  expect(r.emergencyCashCents).toBe(3000000);
});
it('does not inflate a transitive source-to-canonical duplicate chain', () => {
  const now = new Date();
  const d = createDemoImport(now);
  const a = d.batch.accounts[1];
  d.batch.accounts.push(
    { ...a, id: 'bridge', canonicalId: 'confirmed' },
    {
      ...a,
      id: 'other-provider',
      provider: 'plaid',
      connectionId: 'demo-bank',
      sourceId: 'other',
      canonicalId: 'confirmed',
    },
  );
  expect(reconcile(d.userId, d.connections, d.batch, now).eligiblePortfolioCents).toBe(41666667);
  d.batch.accounts.reverse();
  expect(reconcile(d.userId, d.connections, d.batch, now).eligiblePortfolioCents).toBe(41666667);
});
