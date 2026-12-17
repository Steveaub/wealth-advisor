import { createHash, randomBytes } from 'node:crypto';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';
import { localOrigin } from '../support/local-supabase';

/**
 * Helpers for browser tests against the LOCAL Supabase stack only. Every user is fictional
 * (@example.test). The local secret key creates confirmed users for journeys that are not about
 * sign-up; it is never sent to the app.
 */

const localOnly = (url: string | undefined) => localOrigin('Auth test helper URL', url);

export const fictionalEmail = (label: string) =>
  `${label}-${Date.now()}-${randomBytes(3).toString('hex')}@example.test`;
export const fictionalPassword = () => `Fictional-${randomBytes(9).toString('base64url')}`;

export async function createConfirmedUser(label: string) {
  const url = localOnly(process.env.SUPABASE_URL);
  const secret = process.env.E2E_SUPABASE_SECRET_KEY;
  if (!secret) throw new Error('Local secret key unavailable');
  const admin = createClient(url, secret, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const email = fictionalEmail(label);
  const password = fictionalPassword();
  const { error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw new Error(`Could not create a local test user (${error.code ?? 'error'})`);
  return { email, password };
}

export async function signInThroughUi(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

/** The newest link of the given type in the local mail catcher for this address. */
export async function emailLink(to: string, type: 'email' | 'recovery'): Promise<string> {
  const mailpit = localOnly(process.env.E2E_MAILPIT_URL?.replace(/\/$/, ''));
  for (let attempt = 0; attempt < 30; attempt++) {
    const search = await fetch(
      `${mailpit}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`,
    );
    const { messages = [] } = (await search.json()) as { messages?: { ID: string }[] };
    for (const m of messages) {
      const message = (await (await fetch(`${mailpit}/api/v1/message/${m.ID}`)).json()) as {
        HTML?: string;
      };
      const hrefs = [...(message.HTML ?? '').matchAll(/href="([^"]+)"/g)].map((x) =>
        x[1].replace(/&amp;/g, '&'),
      );
      // The token travels in the fragment (#), which browsers never send to servers.
      const link = hrefs.find((h) => h.includes('/auth/confirm#') && h.includes(`type=${type}`));
      if (link) return link;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  // Diagnose instead of guessing: what the mail catcher holds for this address right now.
  const all = (await (
    await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`)
  ).json()) as { messages?: { Subject?: string }[]; messages_count?: number };
  const subjects = (all.messages ?? []).map((m) => m.Subject).join(' | ') || 'none';
  throw new Error(`No ${type} email arrived for the test address (messages: ${subjects})`);
}

export const isSessionCookie = (name: string) => /^sb-.+-auth-token(\.\d+)?$/.test(name);

export async function sessionCookies(context: BrowserContext) {
  return (await context.cookies()).filter((c) => isSessionCookie(c.name));
}

/** Asserts the agreed session-cookie policy on every chunk (local runs are plain HTTP). */
export async function expectCookiePolicy(context: BrowserContext) {
  const cookies = await sessionCookies(context);
  expect(cookies.length).toBeGreaterThan(0);
  for (const c of cookies) {
    expect(c.httpOnly, `${c.name} HttpOnly`).toBe(true);
    expect(c.sameSite, `${c.name} SameSite`).toBe('Lax');
    expect(c.path, `${c.name} Path`).toBe('/');
    // Secure is omitted only for http://127.0.0.1 / localhost (unit-tested for every other origin).
    expect(c.secure, `${c.name} Secure on local HTTP`).toBe(false);
  }
  return cookies;
}

/**
 * Makes the stored session look expired so the next request must refresh it with the refresh
 * token (a real refresh through @supabase/ssr and local Auth, without waiting an hour).
 */
export async function expireStoredSession(context: BrowserContext) {
  const cookies = (await sessionCookies(context)).sort((a, b) => a.name.localeCompare(b.name));
  const raw = cookies.map((c) => c.value).join('');
  if (!raw.startsWith('base64-')) throw new Error('Unexpected session cookie encoding');
  const session = JSON.parse(Buffer.from(raw.slice(7), 'base64url').toString('utf8')) as {
    expires_at: number;
  };
  session.expires_at = Math.floor(Date.now() / 1000) - 60;
  const value = `base64-${Buffer.from(JSON.stringify(session), 'utf8').toString('base64url')}`;
  const base = cookies[0].name.replace(/\.\d+$/, '');
  await context.clearCookies({ name: new RegExp(`^${base.replace(/[-.]/g, '\\$&')}`) });
  await context.addCookies([{ ...cookies[0], name: base, value, expires: cookies[0].expires }]);
  return { before: raw };
}

/** Opens an email link: shows the confirmation screen, consuming nothing. */
export async function openEmailLink(page: Page, link: string) {
  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Continue from your email' })).toBeVisible();
  // The token is dropped from the address bar as soon as the page has read it.
  await expect(page).toHaveURL(/\/auth\/confirm$/);
}

/** Opens an email link and explicitly continues (the only way a token is consumed). */
export async function followEmailLink(page: Page, link: string) {
  await openEmailLink(page, link);
  await page.locator('main form button[type=submit]').click();
}

/** The email shown on the account page for whoever this browser is signed in as. */
export async function signedInEmail(page: Page) {
  await page.goto('/account');
  await expect(page).toHaveURL(/\/account$/);
  const lead = (await page.locator('main section p').nth(1).textContent()) ?? '';
  return /Signed in as (\S+@example\.test)\./.exec(lead)?.[1] ?? null;
}

/** The decoded session stored in this browser's cookies (local fictional users only). */
function storedSession(cookies: { name: string; value: string }[]) {
  const raw = cookies
    .filter((c) => isSessionCookie(c.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((c) => c.value)
    .join('');
  if (!raw.startsWith('base64-')) throw new Error('Unexpected session cookie encoding');
  return JSON.parse(Buffer.from(raw.slice(7), 'base64url').toString('utf8')) as {
    access_token: string;
    refresh_token: string;
  };
}

/** The `session_id` claim of the session stored in this browser's cookies. */
export async function storedSessionId(context: BrowserContext): Promise<string> {
  const { access_token } = storedSession(await context.cookies());
  return (
    JSON.parse(Buffer.from(access_token.split('.')[1], 'base64url').toString()) as {
      session_id: string;
    }
  ).session_id;
}

/** The app's opaque per-account browser-state key for whoever is signed in (mirrors server.ts). */
export async function accountStateKey(context: BrowserContext) {
  const { access_token } = storedSession(await context.cookies());
  const { sub } = JSON.parse(Buffer.from(access_token.split('.')[1], 'base64url').toString()) as {
    sub: string;
  };
  const marker = createHash('sha256').update(`wealth-advisor:account:${sub}`).digest('hex');
  return `wealth-advisor:state:account:${marker.slice(0, 32)}`;
}

/** Makes the app's next sign-out call of this scope fail for this fictional user. */
export async function failSignOut(email: string, scope: 'local' | 'global' | 'others') {
  const proxy = localOnly(process.env.E2E_FAULT_PROXY_URL);
  const res = await fetch(`${proxy}/__faults`, {
    method: 'POST',
    body: JSON.stringify({ email, scope }),
  });
  if (res.status !== 204) throw new Error('Could not arm the test failure');
}

/** Makes the Auth server's session validation (GET /user) fail for this fictional user. */
export async function failSessionValidation(email: string) {
  const proxy = localOnly(process.env.E2E_FAULT_PROXY_URL);
  const res = await fetch(`${proxy}/__faults`, {
    method: 'POST',
    body: JSON.stringify({ email, endpoint: 'user' }),
  });
  if (res.status !== 204) throw new Error('Could not arm the test failure');
}

/**
 * Makes every refresh of this browser's current session fail: 409 like same-session contention,
 * or 400 with a refusal code the app does not recognize.
 */
export async function failRefresh(
  context: BrowserContext,
  fault: 409 | 400 | 'hold' | 'withhold-once' = 409,
) {
  const proxy = localOnly(process.env.E2E_FAULT_PROXY_URL);
  const { refresh_token } = storedSession(await context.cookies()) as { refresh_token: string };
  const res = await fetch(`${proxy}/__faults`, {
    method: 'POST',
    body: JSON.stringify(
      typeof fault === 'number' ? { refresh_token, status: fault } : { refresh_token, mode: fault },
    ),
  });
  if (res.status !== 204) throw new Error('Could not arm the test failure');
  /** Disarms this refresh fault only (parallel tests' cleanup never touches it). */
  return async () => {
    const url = new URL('/__faults', proxy);
    url.searchParams.set('refresh_token', refresh_token);
    await fetch(url, { method: 'DELETE' });
  };
}

/** Refresh requests the fault proxy has seen for this refresh token since its fault was armed. */
export async function refreshRequestCount(refreshToken: string): Promise<number> {
  const url = new URL('/__faults', localOnly(process.env.E2E_FAULT_PROXY_URL));
  url.searchParams.set('refresh_token', refreshToken);
  return ((await (await fetch(url)).json()) as { count: number }).count;
}

/** The refresh token in this context's session cookie. */
export async function storedRefreshToken(context: BrowserContext): Promise<string> {
  return (storedSession(await context.cookies()) as { refresh_token: string }).refresh_token;
}

export async function clearSignOutFailures() {
  const proxy = localOnly(process.env.E2E_FAULT_PROXY_URL);
  await fetch(`${proxy}/__faults`, { method: 'DELETE' });
}
