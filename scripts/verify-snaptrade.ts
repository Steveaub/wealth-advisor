/** Only a provider-confirmed paper/demo user; this script has no account-creation or trade methods. */
import { createSnapTradeTestTransport } from '../src/lib/integrations/snaptrade-transport.server';
import { readSnapTradeTestAccount } from '../src/lib/integrations/snaptrade.server';
import type { Connection } from '../src/lib/integrations/contracts';
import {
  approvedSnapTradePaperUsers,
  providerNetworkBlockReason,
} from '../src/lib/integrations/network-policy.server';
const {
  SNAPTRADE_CLIENT_ID: clientId,
  SNAPTRADE_CONSUMER_KEY: consumerKey,
  SNAPTRADE_TEST_USER_ID: providerUserId,
  SNAPTRADE_TEST_USER_SECRET: userSecret,
} = process.env;
if (
  process.env.SNAPTRADE_TEST_APPROVED !== 'true' ||
  !clientId ||
  !consumerKey ||
  !providerUserId ||
  !userSecret
) {
  console.error(
    'Provider-approved test entitlement and server credentials are required. No provider request made. See docs/INTEGRATIONS.md.',
  );
  process.exit(2);
}
// The allowlist is a separate server-owned setting, so a test user can never approve itself.
const approvedTestUsers = approvedSnapTradePaperUsers();
const blocked = providerNetworkBlockReason('snaptrade-paper');
if (blocked || !approvedTestUsers.includes(providerUserId)) {
  console.error(
    blocked ??
      'SNAPTRADE_TEST_USER_ID is not in SNAPTRADE_APPROVED_PAPER_USER_IDS. No provider request made.',
  );
  process.exit(2);
}
const userId = 'wealth-advisor-test-acceptance';
const connection: Connection = {
  id: 'broker-test-acceptance',
  userId,
  provider: 'snaptrade',
  status: 'active',
  consent: ['accounts:read', 'holdings:read'],
  consentedAt: new Date().toISOString(),
};
try {
  const transport = createSnapTradeTestTransport({
    userId,
    connection,
    clientId,
    consumerKey,
    providerUserId,
    userSecret,
    approvedTestUsers,
  });
  const batch = await readSnapTradeTestAccount(
    { userId, connection, providerUserId, userSecret, approvedTestAccount: true },
    transport,
  );
  if (!batch.accounts.length) throw new Error('No approved test accounts');
  console.log(
    JSON.stringify({
      environment: 'Provider-approved test user only',
      accounts: batch.accounts.length,
      holdings: batch.holdings.length,
      normalizedRecordsRemainUnreviewed: batch.accounts.every((a) => !a.reviewed && a.restricted),
    }),
  );
} catch {
  console.error(
    'SnapTrade test acceptance failed. Check approved test access, signing credentials and network policy. Provider responses and credentials were not logged.',
  );
  process.exitCode = 1;
}
