import { createHmac } from 'node:crypto';
import { assertConsent, type Connection } from './contracts';
import type { SnapTradeReadClient } from './snaptrade.server';
import { assertProviderNetworkAllowed, guardedProviderFetch } from './network-policy.server';
/** Matches official requestAfterHook.ts for read-only GETs: sorted content/path/query and encodeURI key. */
export function signSnapTradeGet(path: string, query: string, consumerKey: string): string {
  return createHmac('sha256', encodeURI(consumerKey))
    .update(JSON.stringify({ content: null, path, query }))
    .digest('base64');
}
interface TestConfiguration {
  userId: string;
  connection: Connection;
  providerUserId: string;
  userSecret: string;
  clientId: string;
  consumerKey: string;
  /** Server-owned allowlist after provider confirms this is a paper/demo account, never browser input. */
  approvedTestUsers: readonly string[];
}
/** Real-money users are never admitted. No configurable hostname, payments, orders or trading endpoints. */
export function createSnapTradeTestTransport(
  config: TestConfiguration,
  transport?: typeof fetch,
  now = () => Date.now(),
): SnapTradeReadClient & {
  readActivitiesPage(accountId: string, offset?: number): Promise<unknown>;
} {
  if (typeof window !== 'undefined') throw new Error('Provider transport is server-only');
  // Real network only through the default-deny policy; injected transports are test doubles.
  if (!transport) assertProviderNetworkAllowed('snaptrade-paper');
  const send = transport ?? guardedProviderFetch('snaptrade-paper');
  function authorize(scope: 'accounts:read' | 'holdings:read' | 'transactions:read') {
    assertConsent(config.connection, config.userId, scope);
    if (
      config.connection.provider !== 'snaptrade' ||
      !config.approvedTestUsers.includes(config.providerUserId) ||
      !config.clientId ||
      !config.consumerKey ||
      !config.userSecret
    )
      throw new Error('SnapTrade approved test entitlement and credentials required');
  }
  async function get(
    path: string,
    scope: 'accounts:read' | 'holdings:read' | 'transactions:read',
    extra: Record<string, string> = {},
  ): Promise<unknown> {
    authorize(scope);
    const query = new URLSearchParams({
      clientId: config.clientId,
      userId: config.providerUserId,
      userSecret: config.userSecret,
      ...extra,
      timestamp: Math.round(now() / 1000).toString(),
    }).toString();
    try {
      const response = await send(`https://api.snaptrade.com${path}?${query}`, {
        method: 'GET',
        headers: {
          Signature: signSnapTradeGet(path, query, config.consumerKey),
          Accept: 'application/json',
        },
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error('Provider request failed');
      return await response.json();
    } catch {
      throw new Error('SnapTrade test read unavailable');
    }
  }
  let accountIds = new Set<string>();
  function matchUser(user: { userId: string; userSecret: string }) {
    if (user.userId !== config.providerUserId || user.userSecret !== config.userSecret)
      throw new Error('Provider user mismatch');
  }
  return {
    async listAccounts(user) {
      matchUser(user);
      const records = (await get('/accounts', 'accounts:read')) as {
        id: string;
        name?: string;
        balance?: { total?: { amount?: number; currency?: string } };
      }[];
      if (
        !Array.isArray(records) ||
        records.length > 100 ||
        records.some((a) => typeof a.id !== 'string')
      )
        throw new Error('Invalid SnapTrade accounts');
      accountIds = new Set(records.map((a) => a.id));
      return records;
    },
    async listPositions(user) {
      matchUser(user);
      if (!accountIds.has(user.accountId)) throw new Error('Account not in authorized import');
      const body = (await get(
        `/accounts/${encodeURIComponent(user.accountId)}/positions/all`,
        'holdings:read',
      )) as {
        results?: {
          instrument?: { id?: string; symbol?: string };
          units?: string;
          currency?: string;
        }[];
      };
      if (!Array.isArray(body.results) || body.results.length > 10000)
        throw new Error('Invalid SnapTrade positions');
      return body.results.map((p, i) => ({
        id: p.instrument?.id ?? `position-${i}`,
        symbol: p.instrument?.symbol,
        units: p.units === undefined ? undefined : Number(p.units),
        currency: p.currency,
      }));
      // No market value guessed from units*price: options/futures have contract multipliers.
    },
    async readActivitiesPage(accountId, offset = 0) {
      if (!accountIds.has(accountId) || !Number.isSafeInteger(offset) || offset < 0)
        throw new Error('Unauthorized account or invalid page');
      return get(`/accounts/${encodeURIComponent(accountId)}/activities`, 'transactions:read', {
        offset: String(offset),
        limit: '100',
      });
      // Raw server-side page deliberately retains activity type/sign; not household spending without mapping review.
    },
  };
}
