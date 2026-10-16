import { assertConsent, cents, type Connection, type ImportBatch } from './contracts';
interface PlaidAccount { account_id: string; name: string; balances: { current: number | null; iso_currency_code?: string | null }; type: string }
function serverOnly() { if (typeof window !== 'undefined') throw new Error('Provider transport is server-only'); }
/** Server only. Caller must resolve accessToken from a server-owned user-scoped vault. No route exposes this method. */
export async function readPlaidSandboxAccounts(input: { userId: string; connection: Connection; accessToken: string; clientId: string; secret: string }, transport: typeof fetch = fetch): Promise<ImportBatch> {
  serverOnly();
  assertConsent(input.connection, input.userId, 'accounts:read');
  if (input.connection.provider !== 'plaid') throw new Error('Incorrect provider');
  if (!input.accessToken || !input.clientId || !input.secret) throw new Error('Plaid sandbox credentials required');
  const response = await transport('https://sandbox.plaid.com/accounts/get', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id: input.clientId, secret: input.secret, access_token: input.accessToken }) });
  if (!response.ok) throw new Error(`Plaid sandbox unavailable (${response.status})`);
  const body = await response.json() as { accounts?: PlaidAccount[] };
  if (!Array.isArray(body.accounts)) throw new Error('Invalid Plaid response');
  const asOf = new Date().toISOString();
  return { accounts: body.accounts.map(a => {
    if (typeof a.account_id !== 'string' || typeof a.name !== 'string' || !a.balances) throw new Error('Invalid Plaid account');
    return { id: `plaid:${a.account_id}`, sourceId: a.account_id, connectionId: input.connection.id, userId: input.userId, provider: 'plaid', name: a.name, currency: a.balances.iso_currency_code ?? 'UNKNOWN', balanceCents: cents(a.balances.current), asOf, classification: 'unreviewed', reviewed: false, restricted: true };
  }), holdings: [], transactions: [], warnings: ['Account retrieval time is not proof of institution balance freshness. Review provider timestamps and classifications before accepting.', 'Transaction synchronization not yet enabled; accounts-only coverage.'] };
}
