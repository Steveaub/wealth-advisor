import { randomBytes } from 'node:crypto';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { createClient } from '@supabase/supabase-js';

/**
 * Helpers for browser tests against the LOCAL Supabase stack only. Every user is fictional
 * (@example.test). The local secret key creates confirmed users for journeys that are not about
 * sign-up; it is never sent to the app.
 */

function localOnly(url: string | undefined) {
  if (!url || !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url))
    throw new Error('Auth test helpers only run against a local Supabase stack');
  return url;
}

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
      const link = hrefs.find((h) => h.includes('/auth/confirm?') && h.includes(`type=${type}`));
      if (link) return link;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`No ${type} email arrived for the test address`);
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
