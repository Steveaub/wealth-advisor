/**
 * Network policy for financial data providers. Server only.
 *
 * Default-deny: provider network calls are refused unless every condition below holds.
 * Injected transports (unit-test mocks) never reach the network and are unaffected.
 */
export type ProviderNetwork = 'plaid-sandbox' | 'snaptrade-paper';
type Env = Record<string, string | undefined>;

const truthy = (v: string | undefined) => v !== undefined && v !== '' && v !== '0' && v !== 'false';

export function providerNetworkBlockReason(
  network: ProviderNetwork,
  env: Env = process.env,
): string | null {
  if (typeof window !== 'undefined') return 'Provider transport is server-only.';
  // Test runners and CI must never reach a financial provider, whatever credentials exist.
  if (truthy(env.VITEST) || env.NODE_ENV === 'test')
    return 'Provider network access is disabled in test environments.';
  if (truthy(env.CI)) return 'Provider network access is disabled in CI.';
  if (network === 'snaptrade-paper') {
    // SnapTrade has no separate sandbox host: its only host serves real brokerage accounts.
    if (env.NODE_ENV === 'production')
      return 'SnapTrade network access is disabled in production builds.';
    if (env.SNAPTRADE_PAPER_NETWORK_ENABLED !== 'true')
      return 'SnapTrade network access is disabled. Set SNAPTRADE_PAPER_NETWORK_ENABLED=true only for a provider-confirmed paper account.';
  }
  return null;
}

export function assertProviderNetworkAllowed(network: ProviderNetwork, env: Env = process.env) {
  const reason = providerNetworkBlockReason(network, env);
  if (reason) throw new Error(reason);
}

/** Wraps the global fetch so the policy is re-checked on every provider request. */
export function guardedProviderFetch(network: ProviderNetwork): typeof fetch {
  return (input, init) => {
    assertProviderNetworkAllowed(network);
    return globalThis.fetch(input, init);
  };
}

/** Server-owned paper-account allowlist; never derived from the user being checked. */
export function approvedSnapTradePaperUsers(env: Env = process.env): string[] {
  return (env.SNAPTRADE_APPROVED_PAPER_USER_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}
