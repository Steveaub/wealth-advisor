/**
 * Network policy for financial data providers. Server only.
 *
 * Every provider request goes through providerTransport(), which is the single execution
 * boundary. It enforces, on every request:
 *   1. the exact provider host over HTTPS (no other host, scheme or port);
 *   2. for the real network: the default-deny environment policy below;
 *   3. for an injected transport: that we are inside a test runner. Injected transports are a
 *      test-only facility, so passing an arbitrary HTTP function cannot bypass rules 1 or 2
 *      in production, CI scripts or a developer shell.
 *
 * The environment is read at request time, not captured, so a policy change takes effect on
 * the next request. Setting VITEST or NODE_ENV=test in a real deployment is an operator-level
 * action and is out of scope for this control.
 */
export type ProviderNetwork = 'plaid-sandbox' | 'snaptrade-paper';
type Env = Record<string, string | undefined>;

const HOSTS: Record<ProviderNetwork, string> = {
  'plaid-sandbox': 'sandbox.plaid.com',
  // SnapTrade has no separate sandbox host: this host serves real brokerage accounts.
  'snaptrade-paper': 'api.snaptrade.com',
};

const truthy = (v: string | undefined) => v !== undefined && v !== '' && v !== '0' && v !== 'false';

export function isTestRuntime(env: Env = process.env): boolean {
  return truthy(env.VITEST) || env.NODE_ENV === 'test';
}

export function providerNetworkBlockReason(
  network: ProviderNetwork,
  env: Env = process.env,
): string | null {
  if (typeof window !== 'undefined') return 'Provider transport is server-only.';
  // Test runners and CI must never reach a financial provider, whatever credentials exist.
  if (isTestRuntime(env)) return 'Provider network access is disabled in test environments.';
  if (truthy(env.CI)) return 'Provider network access is disabled in CI.';
  if (network === 'snaptrade-paper') {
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

function injectedBlockReason(env: Env): string | null {
  if (typeof window !== 'undefined') return 'Provider transport is server-only.';
  return isTestRuntime(env)
    ? null
    : 'Injected provider transports are only permitted inside a test runner.';
}

function assertHost(network: ProviderNetwork, input: RequestInfo | URL) {
  const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Provider request URL is invalid.');
  }
  if (url.protocol !== 'https:' || url.hostname !== HOSTS[network] || url.port !== '')
    throw new Error(`Provider request host is not allowed for ${network}.`);
}

/**
 * Returns the only function provider code may use to send requests. With no argument it
 * uses the real network under the environment policy; with an injected transport it only
 * works inside a test runner. Both are re-checked on every request.
 * Throws at creation when the current environment already forbids the path, so callers get
 * a clear policy error instead of a generic provider failure.
 */
export function providerTransport(network: ProviderNetwork, injected?: typeof fetch): typeof fetch {
  const check = () =>
    injected ? injectedBlockReason(process.env) : providerNetworkBlockReason(network, process.env);
  const initial = check();
  if (initial) throw new Error(initial);
  const send = injected ?? ((input, init) => globalThis.fetch(input, init));
  return async (input, init) => {
    const reason = check();
    if (reason) throw new Error(reason);
    assertHost(network, input);
    return send(input, init);
  };
}

/** Server-owned paper-account allowlist; never derived from the user being checked. */
export function approvedSnapTradePaperUsers(env: Env = process.env): string[] {
  return (env.SNAPTRADE_APPROVED_PAPER_USER_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}
