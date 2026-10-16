import { expect, it, vi } from 'vitest';
import { createDemoImport } from './index';
import { createPlaidSandboxLifecycle } from './plaid-lifecycle.server';
it('runs sandbox-only Link, exchange and revocation lifecycle with no payment product', async () => {
  const d = createDemoImport();
  const transport = vi
    .fn<typeof fetch>()
    .mockImplementation(
      async (url) =>
        new Response(
          JSON.stringify(
            String(url).endsWith('/link/token/create')
              ? { link_token: 'link-sandbox-fixture' }
              : String(url).endsWith('/item/public_token/exchange')
                ? { access_token: 'access-sandbox-fixture', item_id: 'item' }
                : String(url).endsWith('/sandbox/public_token/create')
                  ? { public_token: 'public-sandbox-fixture' }
                  : {},
          ),
        ),
    );
  const lifecycle = createPlaidSandboxLifecycle(
    { userId: d.userId, connection: d.connections[0], clientId: 'fixture', secret: 'fixture' },
    transport,
  );
  expect((await lifecycle.createLinkToken()).linkToken).toContain('sandbox');
  const token = await lifecycle.createSandboxPublicToken();
  const exchanged = await lifecycle.exchangePublicToken(token);
  expect((await lifecycle.removeItem(exchanged.accessToken)).removed).toBe(true);
  expect(
    transport.mock.calls.every(([url]) => String(url).startsWith('https://sandbox.plaid.com/')),
  ).toBe(true);
  expect(JSON.parse(transport.mock.calls[0][1]!.body as string).products).toEqual(['transactions']);
  await expect(lifecycle.exchangePublicToken('public-production-invalid')).rejects.toThrow(
    'Sandbox',
  );
});
it('bounds transaction pages and preserves final cursor/partial coverage', async () => {
  const d = createDemoImport();
  let page = 0;
  const transport = vi
    .fn<typeof fetch>()
    .mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            added: [],
            modified: [],
            removed: [],
            next_cursor: String(++page),
            has_more: true,
          }),
        ),
    );
  const lifecycle = createPlaidSandboxLifecycle(
    { userId: d.userId, connection: d.connections[0], clientId: 'fixture', secret: 'fixture' },
    transport,
  );
  const result = await lifecycle.syncTransactions('access-sandbox-fixture', undefined, 2);
  expect(result.pages).toHaveLength(2);
  expect(result.nextCursor).toBe('2');
  expect(result.hasMore).toBe(true);
});
it('allows remote administrative cleanup after local revocation while blocking new links', async () => {
  const d = createDemoImport();
  d.connections[0].status = 'revoked';
  d.connections[0].consent = [];
  const transport = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'));
  const lifecycle = createPlaidSandboxLifecycle(
    { userId: d.userId, connection: d.connections[0], clientId: 'fixture', secret: 'fixture' },
    transport,
  );
  await expect(lifecycle.createLinkToken()).rejects.toThrow('not authorized');
  await expect(lifecycle.removeItem('access-sandbox-fixture')).resolves.toEqual({ removed: true });
  expect(transport).toHaveBeenCalledTimes(1);
});
