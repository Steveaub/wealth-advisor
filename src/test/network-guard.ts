/**
 * Unit tests never reach the network. Tests that need HTTP behavior must inject or stub a mock;
 * vi.unstubAllGlobals() restores this blocker, not the real fetch.
 */
globalThis.fetch = async (input: RequestInfo | URL) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  throw new Error(`Network access is disabled in unit tests (attempted ${new URL(url).host}).`);
};
