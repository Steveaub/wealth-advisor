/** Explicit provider sandbox acceptance; never run by installation, CI or application startup. */
import { createPlaidSandboxLifecycle } from '../src/lib/integrations/plaid-lifecycle.server';
import { readPlaidSandboxAccounts } from '../src/lib/integrations/plaid.server';
import type { Connection } from '../src/lib/integrations/contracts';
const clientId = process.env.PLAID_CLIENT_ID;
const secret = process.env.PLAID_SANDBOX_SECRET;
if (!clientId || !secret) {
  console.error(
    'Missing PLAID_CLIENT_ID or PLAID_SANDBOX_SECRET. Configure securely, then retry. No provider request made.',
  );
  process.exit(2);
}
const userId = 'wealth-advisor-sandbox-acceptance';
const connection: Connection = {
  id: 'sandbox-acceptance',
  userId,
  provider: 'plaid',
  status: 'active',
  consent: ['accounts:read', 'transactions:read'],
  consentedAt: new Date().toISOString(),
};
const service = createPlaidSandboxLifecycle({ userId, connection, clientId, secret });
let accessToken: string | undefined;
try {
  const publicToken = await service.createSandboxPublicToken();
  accessToken = (await service.exchangePublicToken(publicToken)).accessToken;
  const accounts = await readPlaidSandboxAccounts({
    userId,
    connection,
    clientId,
    secret,
    accessToken,
  });
  const sync = await service.syncTransactions(accessToken);
  if (!accounts.accounts.length) throw new Error('No sandbox accounts');
  console.log(
    JSON.stringify({
      environment: 'Plaid sandbox only',
      accounts: accounts.accounts.length,
      transactionPages: sync.pages.length,
      historyComplete: !sync.hasMore,
      normalizedRecordsRemainUnreviewed: accounts.accounts.every(
        (a) => !a.reviewed && a.restricted,
      ),
    }),
  );
} catch {
  console.error(
    'Plaid sandbox acceptance failed. Check credentials, product entitlement and network access. Provider responses and tokens were not logged.',
  );
  process.exitCode = 1;
} finally {
  if (accessToken) {
    try {
      await service.removeItem(accessToken);
      console.log('Sandbox test Item removed.');
    } catch {
      console.error(
        'Sandbox test Item cleanup failed. Remove this test Item in the provider dashboard before retrying.',
      );
      process.exitCode = 1;
    }
  }
}
