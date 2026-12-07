import { expect, test } from '@playwright/test';
import {
  createConfirmedUser,
  emailLink,
  expectCookiePolicy,
  expireStoredSession,
  fictionalEmail,
  fictionalPassword,
  sessionCookies,
  signInThroughUi,
} from './fixtures/auth';

/**
 * S2 acceptance against the real @supabase/ssr library and the local Supabase Auth server:
 * protected routes, registration with email verification, sign-in, cookie policy, refresh,
 * sign-out (local and global), password recovery, and session revocation. Fictional users only.
 */
test.use({ storageState: { cookies: [], origins: [] } });

test.describe('signed out', () => {
  test('pages redirect to sign-in, APIs answer 401, public pages stay open', async ({
    page,
    request,
  }) => {
    for (const path of ['/', '/account', '/intake', '/prototype', '/reset-password']) {
      await page.goto(path);
      await expect(page, path).toHaveURL(/\/login$/);
    }
    for (const path of ['/api/advisor', '/api/intake', '/api/conversation']) {
      const res = await request.post(path, { data: {} });
      expect(res.status(), path).toBe(401);
      expect(res.headers()['cache-control']).toContain('no-store');
    }
    for (const path of ['/privacy', '/login', '/register', '/forgot-password', '/check-email']) {
      const res = await page.goto(path);
      expect(res?.status(), path).toBe(200);
      await expect(page).toHaveURL(new RegExp(`${path}$`));
    }
    // A forged or malformed confirmation link never signs anyone in.
    await page.goto('/auth/confirm?token_hash=forged-token-hash&type=email');
    await expect(page).toHaveURL(/\/login\?error=link_invalid$/);
    await page.goto('/auth/confirm?token_hash=x&type=signup');
    await expect(page).toHaveURL(/\/login\?error=link_invalid$/);
    expect(await sessionCookies(page.context())).toHaveLength(0);
  });
});

test('register, verify email, sign in, refresh and sign out with secure cookies', async ({
  page,
  context,
}) => {
  const email = fictionalEmail('register');
  const password = fictionalPassword();

  // Registration: weak and mismatched passwords are refused with fixed messages.
  await page.goto('/register');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password (at least 12 characters)').fill(password);
  await page.getByLabel('Confirm password').fill(`${password}x`);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.locator('main [role=alert]')).toHaveText('The two passwords don’t match.');

  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password (at least 12 characters)').fill(password);
  await page.getByLabel('Confirm password').fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/check-email$/);
  expect(await sessionCookies(context)).toHaveLength(0);

  // Unconfirmed accounts cannot sign in.
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('main [role=alert]')).toHaveText(
    'Confirm your email first: use the link we sent you.',
  );

  // Email verification through the real link signs the person in.
  const link = await emailLink(email, 'email');
  expect(new URL(link).pathname).toBe('/auth/confirm');
  await page.goto(link);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('link', { name: 'Account' })).toBeVisible();
  const first = await expectCookiePolicy(context);
  // Scripts can never read the session.
  expect(await page.evaluate(() => document.cookie)).not.toMatch(/sb-.*-auth-token/);
  // The link works once.
  await page.goto(link);
  await expect(page).toHaveURL(/\/login\?error=link_invalid$/);

  // Refresh: an expired stored session is renewed by proxy.ts, with the same cookie policy.
  const { before } = await expireStoredSession(context);
  await page.goto('/account');
  await expect(page).toHaveURL(/\/account$/);
  const refreshed = await expectCookiePolicy(context);
  const after = refreshed
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((c) => c.value)
    .join('');
  expect(after).not.toBe(before);
  expect(first.length).toBeGreaterThan(0);

  // Sign out: every session cookie and chunk is gone, and protected pages need sign-in again.
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(/\/login\?signed_out=local$/);
  await expect(page.locator('main [role=status]')).toHaveText('You are signed out.');
  expect(await sessionCookies(context)).toHaveLength(0);
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);

  // Password sign-in works and sets the same cookie policy.
  await signInThroughUi(page, email, password);
  await expect(page).toHaveURL(/\/$/);
  await expectCookiePolicy(context);
});

test('the revoked session cannot be refreshed after sign-out', async ({ page, context }) => {
  const { email, password } = await createConfirmedUser('revoke');
  await signInThroughUi(page, email, password);
  const stolen = await sessionCookies(context);
  await page.goto('/account');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(/\/login\?signed_out=local$/);

  // Replaying the old cookies after sign-out: the refresh token was revoked server-side.
  await context.addCookies(stolen);
  await expireStoredSession(context);
  await page.goto('/account');
  await expect(page).toHaveURL(/\/login$/);
});

test('sign out of all devices revokes other sessions', async ({ browser, page }) => {
  const { email, password } = await createConfirmedUser('global');
  await signInThroughUi(page, email, password);
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await signInThroughUi(otherPage, email, password);

  await page.goto('/account');
  await page.getByRole('button', { name: 'Sign out of all devices' }).click();
  await expect(page).toHaveURL(/\/login\?signed_out=global$/);
  await expect(page.locator('main [role=status]')).toHaveText(
    'You are signed out on every device.',
  );

  // The other device's access token may live until it expires; its next refresh is refused.
  await expireStoredSession(other);
  await otherPage.goto('/account');
  await expect(otherPage).toHaveURL(/\/login$/);
  await other.close();
});

test('password recovery sets a new password and signs out other sessions', async ({
  browser,
  page,
  context,
}) => {
  const { email, password } = await createConfirmedUser('recover');
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await signInThroughUi(otherPage, email, password);

  // The same answer for any address (no account enumeration).
  await page.goto('/forgot-password');
  await page.getByLabel('Email').fill(fictionalEmail('nobody'));
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page).toHaveURL(/\/check-email\?for=reset$/);
  await page.goto('/forgot-password');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page).toHaveURL(/\/check-email\?for=reset$/);

  const link = await emailLink(email, 'recovery');
  await page.goto(link);
  await expect(page).toHaveURL(/\/reset-password$/);
  await expectCookiePolicy(context);

  const next = fictionalPassword();
  await page.getByLabel('New password (at least 12 characters)').fill(next);
  await page.getByLabel('Confirm new password').fill(next);
  await page.getByRole('button', { name: 'Save new password' }).click();
  await expect(page).toHaveURL(/\/account\?updated=password$/);
  await expect(page.locator('main [role=status]')).toHaveText(
    'Password changed. Other devices were signed out.',
  );

  // The other session can no longer refresh.
  await expireStoredSession(other);
  await otherPage.goto('/account');
  await expect(otherPage).toHaveURL(/\/login$/);
  await other.close();

  // Old password refused; new password works.
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('main [role=alert]')).toHaveText(
    'That email and password don’t match an account we can sign in.',
  );
  await signInThroughUi(page, email, next);
  await expect(page).toHaveURL(/\/$/);
});
