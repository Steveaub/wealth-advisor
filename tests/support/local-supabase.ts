/**
 * Browser tests only ever talk to a LOCAL Supabase stack. These checks apply to the effective
 * configuration, whether it comes from the environment (CI, a developer's shell) or from
 * `supabase status`, and run before any test service starts.
 */

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** The URL's origin if it is a plain local http origin (no credentials, path, query or hash). */
export function localOrigin(name: string, value: string | undefined): string {
  let url: URL;
  try {
    url = new URL(value ?? '');
  } catch {
    throw new Error(`${name} must be a local Supabase URL (http://127.0.0.1:<port>)`);
  }
  const bare =
    url.protocol === 'http:' &&
    LOCAL_HOSTS.has(url.hostname) &&
    !url.username &&
    !url.password &&
    url.pathname === '/' &&
    !url.search &&
    !url.hash;
  if (!bare || !/^http:\/\/[^/?#@]+\/?$/.test(value ?? ''))
    throw new Error(
      `${name} must be a local Supabase URL; browser tests never use a cloud project`,
    );
  return url.origin;
}

type Env = Record<string, string | undefined>;

/**
 * Resolves the local stack's URL, keys and mail catcher into `env`, reading `supabase status`
 * only when the environment does not already provide the URL and publishable key, then
 * validates every URL the tests and the app will use. Throws on anything non-local.
 */
export function resolveLocalSupabase(env: Env, readStatus: () => string): void {
  if (!(env.SUPABASE_URL && env.SUPABASE_PUBLISHABLE_KEY)) {
    const out = readStatus();
    const value = (key: string) => out.match(new RegExp(`^${key}="?([^"\\n]*)"?$`, 'm'))?.[1];
    env.SUPABASE_URL = value('API_URL');
    env.SUPABASE_PUBLISHABLE_KEY = value('PUBLISHABLE_KEY') ?? '';
    env.E2E_SUPABASE_SECRET_KEY = value('SECRET_KEY') ?? '';
    env.E2E_MAILPIT_URL = value('MAILPIT_URL') ?? 'http://127.0.0.1:54324';
  }
  env.SUPABASE_URL = localOrigin('SUPABASE_URL', env.SUPABASE_URL);
  env.E2E_MAILPIT_URL = localOrigin(
    'E2E_MAILPIT_URL',
    env.E2E_MAILPIT_URL ?? 'http://127.0.0.1:54324',
  );
}
