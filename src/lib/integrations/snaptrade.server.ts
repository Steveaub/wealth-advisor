import { assertConsent, cents, type Connection, type ImportBatch } from './contracts';
/** Narrow port for the official signed server SDK; no custom signing or trading methods. */
export interface SnapTradeReadClient {
  listAccounts(user: {
    userId: string;
    userSecret: string;
  }): Promise<
    { id: string; name?: string; balance?: { total?: { amount?: number; currency?: string } } }[]
  >;
  listPositions(user: {
    userId: string;
    userSecret: string;
    accountId: string;
  }): Promise<
    { id: string; symbol?: string; units?: number; marketValue?: number; currency?: string }[]
  >;
}
/** Only a provider-approved test account may be supplied. No separate SnapTrade sandbox endpoint is assumed. */
export async function readSnapTradeTestAccount(
  input: {
    userId: string;
    connection: Connection;
    providerUserId: string;
    userSecret: string;
    approvedTestAccount: boolean;
  },
  client: SnapTradeReadClient,
): Promise<ImportBatch> {
  if (typeof window !== 'undefined') throw new Error('Provider transport is server-only');
  assertConsent(input.connection, input.userId, 'accounts:read');
  assertConsent(input.connection, input.userId, 'holdings:read');
  if (
    input.connection.provider !== 'snaptrade' ||
    !input.approvedTestAccount ||
    !input.providerUserId ||
    !input.userSecret
  )
    throw new Error('Approved SnapTrade test account and server credentials required');
  const user = { userId: input.providerUserId, userSecret: input.userSecret };
  const asOf = new Date().toISOString();
  try {
    const accounts = await client.listAccounts(user);
    const positions = await Promise.all(
      accounts.map((a) => client.listPositions({ ...user, accountId: a.id })),
    );
    return {
      accounts: accounts.map((a) => ({
        id: `snaptrade:${a.id}`,
        sourceId: a.id,
        connectionId: input.connection.id,
        userId: input.userId,
        provider: 'snaptrade',
        name: a.name ?? 'Brokerage account',
        currency: a.balance?.total?.currency ?? 'UNKNOWN',
        balanceCents: cents(a.balance?.total?.amount),
        asOf,
        classification: 'unreviewed',
        reviewed: false,
        restricted: true,
      })),
      holdings: positions.flatMap((list, i) =>
        list.map((p) => ({
          id: `snaptrade:${accounts[i].id}:${p.id}`,
          sourceId: p.id,
          accountId: `snaptrade:${accounts[i].id}`,
          userId: input.userId,
          symbol: p.symbol,
          quantity: Number.isFinite(p.units) ? p.units! : null,
          valueCents: cents(p.marketValue),
          currency: p.currency ?? 'UNKNOWN',
          asOf,
        })),
      ),
      transactions: [],
      warnings: [
        'SDK adapter requires provider-approved testing and official signed SDK wiring. Retrieval time is not institution freshness.',
        'Brokerage cash and restricted assets require explicit account review; transaction coverage unavailable.',
      ],
    };
  } catch {
    throw new Error('SnapTrade test import unavailable');
  }
}
