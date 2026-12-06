import { providerTransport } from './network-policy.server';
import { assertConsent, cents, type Connection, type ImportBatch } from './contracts';
interface PlaidAccount {
  account_id: string;
  name: string;
  balances: { current: number | null; iso_currency_code?: string | null };
  type: string;
  subtype?: string | null;
}
/** Plaid's type/subtype vocabulary is short lowercase words; anything else is dropped, not stored. */
const PLAID_KIND = /^[a-z0-9][a-z0-9 _-]{0,39}$/;
const kind = (v: unknown) => (typeof v === 'string' && PLAID_KIND.test(v) ? v : undefined);
function serverOnly() {
  if (typeof window !== 'undefined') throw new Error('Provider transport is server-only');
}
async function sandboxPost(
  path: '/accounts/get' | '/transactions/sync',
  payload: Record<string, unknown>,
  transport: typeof fetch | undefined,
) {
  // Policy and host are enforced on every request; injected transports only work in tests.
  const send = providerTransport('plaid-sandbox', transport);
  try {
    return await send(`https://sandbox.plaid.com${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new Error('Plaid sandbox transport unavailable');
  }
}
/** Server only. Caller must resolve accessToken from a server-owned user-scoped vault. No route exposes this method. */
export async function readPlaidSandboxAccounts(
  input: {
    userId: string;
    connection: Connection;
    accessToken: string;
    clientId: string;
    secret: string;
  },
  transport?: typeof fetch,
): Promise<ImportBatch> {
  serverOnly();
  assertConsent(input.connection, input.userId, 'accounts:read');
  if (input.connection.provider !== 'plaid') throw new Error('Incorrect provider');
  if (!input.accessToken || !input.clientId || !input.secret)
    throw new Error('Plaid sandbox credentials required');
  const response = await sandboxPost(
    '/accounts/get',
    { client_id: input.clientId, secret: input.secret, access_token: input.accessToken },
    transport,
  );
  if (!response.ok) throw new Error(`Plaid sandbox unavailable (${response.status})`);
  const body = (await response.json()) as { accounts?: PlaidAccount[] };
  if (!Array.isArray(body.accounts)) throw new Error('Invalid Plaid response');
  const asOf = new Date().toISOString();
  return {
    accounts: body.accounts.map((a) => {
      if (typeof a.account_id !== 'string' || typeof a.name !== 'string' || !a.balances)
        throw new Error('Invalid Plaid account');
      const providerType = kind(a.type);
      const providerSubtype = kind(a.subtype);
      return {
        id: `plaid:${a.account_id}`,
        sourceId: a.account_id,
        connectionId: input.connection.id,
        userId: input.userId,
        provider: 'plaid',
        name: a.name,
        currency: a.balances.iso_currency_code ?? 'UNKNOWN',
        balanceCents: cents(a.balances.current),
        asOf,
        classification: 'unreviewed',
        reviewed: false,
        restricted: true,
        ...(providerType ? { providerType } : {}),
        ...(providerSubtype ? { providerSubtype } : {}),
      };
    }),
    holdings: [],
    transactions: [],
    warnings: [
      'Account retrieval time is not proof of institution balance freshness. Review provider timestamps and classifications before accepting.',
      'Transaction synchronization not yet enabled; accounts-only coverage.',
    ],
  };
}

interface PlaidTransaction {
  transaction_id: string;
  account_id: string;
  amount: number;
  iso_currency_code?: string | null;
  date: string;
  pending: boolean;
}
/** One cursor page per call. Caller persists cursor and applies removed IDs atomically, only after a successful page. */
export async function readPlaidSandboxTransactions(
  input: {
    userId: string;
    connection: Connection;
    accessToken: string;
    clientId: string;
    secret: string;
    cursor?: string;
  },
  transport?: typeof fetch,
) {
  serverOnly();
  assertConsent(input.connection, input.userId, 'transactions:read');
  if (
    input.connection.provider !== 'plaid' ||
    !input.accessToken ||
    !input.clientId ||
    !input.secret
  )
    throw new Error('Plaid sandbox credentials required');
  const response = await sandboxPost(
    '/transactions/sync',
    {
      client_id: input.clientId,
      secret: input.secret,
      access_token: input.accessToken,
      ...(input.cursor ? { cursor: input.cursor } : {}),
      count: 100,
    },
    transport,
  );
  if (!response.ok) throw new Error(`Plaid sandbox unavailable (${response.status})`);
  const body = (await response.json()) as {
    added?: PlaidTransaction[];
    modified?: PlaidTransaction[];
    removed?: { transaction_id: string; account_id: string }[];
    next_cursor?: string;
    has_more?: boolean;
  };
  if (
    !Array.isArray(body.added) ||
    !Array.isArray(body.modified) ||
    !Array.isArray(body.removed) ||
    typeof body.next_cursor !== 'string' ||
    typeof body.has_more !== 'boolean'
  )
    throw new Error('Invalid Plaid transaction page');
  const normalize = (t: PlaidTransaction) => {
    const amountCents = cents(t.amount);
    if (
      amountCents === null ||
      typeof t.transaction_id !== 'string' ||
      typeof t.account_id !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(t.date) ||
      typeof t.pending !== 'boolean'
    )
      throw new Error('Invalid Plaid transaction');
    return {
      id: `plaid:${t.transaction_id}`,
      accountId: `plaid:${t.account_id}`,
      userId: input.userId,
      sourceId: t.transaction_id,
      amountCents,
      currency: t.iso_currency_code ?? 'UNKNOWN',
      date: t.date,
      pending: t.pending,
    };
  };
  return {
    added: body.added.map(normalize),
    modified: body.modified.map(normalize),
    removed: body.removed.map((t) => {
      if (typeof t.transaction_id !== 'string' || typeof t.account_id !== 'string')
        throw new Error('Invalid removed transaction');
      return {
        id: `plaid:${t.transaction_id}`,
        accountId: `plaid:${t.account_id}`,
        userId: input.userId,
      };
    }),
    nextCursor: body.next_cursor,
    hasMore: body.has_more,
    warnings: [
      'Partial transaction history until all pages are applied; pending transactions are not posted spending.',
    ],
  };
}
