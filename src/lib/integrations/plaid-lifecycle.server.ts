import { providerTransport } from './network-policy.server';
import { assertConsent, type Connection } from './contracts';
import { readPlaidSandboxTransactions } from './plaid.server';
interface Configuration {
  userId: string;
  connection: Connection;
  clientId: string;
  secret: string;
}
/** Server service methods only. Authenticated caller/vault and durable consent must wrap these before any route exposure. */
export function createPlaidSandboxLifecycle(config: Configuration, transport?: typeof fetch) {
  // Fail fast with the policy reason; every request below is checked again.
  const send = providerTransport('plaid-sandbox', transport);
  async function post(path: string, body: Record<string, unknown>, revokeOnly = false) {
    if (typeof window !== 'undefined') throw new Error('Provider transport is server-only');
    if (revokeOnly) {
      if (!config.userId || config.connection.userId !== config.userId)
        throw new Error('Not authorized');
    } else assertConsent(config.connection, config.userId, 'accounts:read');
    if (config.connection.provider !== 'plaid' || !config.clientId || !config.secret)
      throw new Error('Plaid sandbox credentials required');
    try {
      const response = await send(`https://sandbox.plaid.com${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: config.clientId, secret: config.secret, ...body }),
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error('Provider request failed');
      return (await response.json()) as Record<string, unknown>;
    } catch {
      throw new Error('Plaid sandbox lifecycle unavailable');
    }
  }
  return {
    async createLinkToken() {
      assertConsent(config.connection, config.userId, 'transactions:read');
      const body = await post('/link/token/create', {
        user: { client_user_id: config.userId },
        client_name: 'Wealth Advisor Sandbox',
        products: ['transactions'],
        country_codes: ['US'],
        language: 'en',
      });
      if (typeof body.link_token !== 'string') throw new Error('Invalid Link token response');
      return {
        linkToken: body.link_token,
        expiration: typeof body.expiration === 'string' ? body.expiration : null,
      };
    },
    async createSandboxPublicToken(institutionId = 'ins_109508') {
      assertConsent(config.connection, config.userId, 'transactions:read');
      const body = await post('/sandbox/public_token/create', {
        institution_id: institutionId,
        initial_products: ['transactions'],
      });
      if (typeof body.public_token !== 'string') throw new Error('Invalid sandbox token response');
      return body.public_token;
    },
    async exchangePublicToken(publicToken: string) {
      if (!publicToken || !publicToken.startsWith('public-sandbox-'))
        throw new Error('Sandbox public token required');
      const body = await post('/item/public_token/exchange', { public_token: publicToken });
      if (
        typeof body.access_token !== 'string' ||
        !body.access_token.startsWith('access-sandbox-') ||
        typeof body.item_id !== 'string'
      )
        throw new Error('Invalid sandbox exchange response');
      return { accessToken: body.access_token, itemId: body.item_id }; // Vault only, never client response.
    },
    async removeItem(accessToken: string) {
      if (!accessToken.startsWith('access-sandbox-'))
        throw new Error('Sandbox access token required');
      await post('/item/remove', { access_token: accessToken }, true);
      return { removed: true as const }; // Block local reads immediately; retry remote removal if needed, then delete vault credential.
    },
    async syncTransactions(accessToken: string, cursor?: string, maxPages = 5) {
      if (
        !accessToken.startsWith('access-sandbox-') ||
        !Number.isSafeInteger(maxPages) ||
        maxPages < 1 ||
        maxPages > 20
      )
        throw new Error('Invalid sandbox synchronization request');
      const pages = [];
      let nextCursor = cursor;
      let hasMore = true;
      for (let i = 0; i < maxPages && hasMore; i++) {
        const page = await readPlaidSandboxTransactions(
          { ...config, accessToken, cursor: nextCursor },
          transport,
        );
        if (page.hasMore && page.nextCursor === nextCursor)
          throw new Error('Plaid cursor did not advance');
        pages.push(page);
        nextCursor = page.nextCursor;
        hasMore = page.hasMore;
      }
      return { pages, nextCursor, hasMore }; // Atomically commit pages + cursor; discard on provider mutation errors.
    },
  };
}
