import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  clearSignOutFailures,
  createConfirmedUser,
  emailLink,
  expectCookiePolicy,
  expireStoredSession,
  failSignOut,
  fictionalEmail,
  fictionalPassword,
  followEmailLink,
  openEmailLink,
  sessionCookies,
  signedInEmail,
  signInThroughUi,
} from './fixtures/auth';

/**
 * S2 acceptance against the real @supabase/ssr library and the local Supabase Auth server:
 * protected routes, registration with email verification, explicit link confirmation and account
 * switching, cookie policy, refresh, sign-out (local and global), password recovery, revocation,
 * and honest reporting when the provider fails to revoke. Fictional users only.
 */
test.use({ storageState: { cookies: [], origins: [] } });

// The page's own messages (Next.js also renders a route announcer with role="alert").
const alert = (page: Page) => page.locator('main [role=alert]');
const status = (page: Page) => page.locator('main [role=status]');

test.afterEach(clearSignOutFailures);

/** Registers through the UI in a signed-out context; returns the confirmation link. */
async function registerElsewhere(context: BrowserContext, label: string) {
  const page = await context.newPage();
  const email = fictionalEmail(label);
  const password = fictionalPassword();
  await page.goto('/register');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password (at least 12 characters)').fill(password);
  await page.getByLabel('Confirm password').fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/check-email$/);
  await page.close();
  return { email, password, link: await emailLink(email, 'email') };
}

async function requestReset(page: Page, email: string) {
  await page.goto('/forgot-password');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page).toHaveURL(/\/check-email\?for=reset$/);
}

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
    expect(await sessionCookies(page.context())).toHaveLength(0);
  });

  test('confirmation links: opening consumes nothing; malformed and forged tokens are refused', async ({
    page,
    request,
  }) => {
    // The page sends no referrer and is never cached.
    const res = await request.get('/auth/confirm');
    expect(res.status()).toBe(200);
    expect(res.headers()['referrer-policy']).toBe('no-referrer');
    expect(res.headers()['cache-control']).toContain('no-store');

    // Incomplete, wrong-type and query-string links show an error and offer no action.
    for (const link of [
      '/auth/confirm',
      '/auth/confirm#token_hash=x&type=email',
      '/auth/confirm#token_hash=abcdefghijkl&type=signup',
      '/auth/confirm?token_hash=abcdefghijkl&type=email',
    ]) {
      await page.goto(link);
      await expect(alert(page), link).toHaveText(
        'This link is incomplete or invalid. Request a new one.',
      );
      await expect(page.locator('main form')).toHaveCount(0);
    }

    // A well-formed but forged token is refused only when the person continues.
    await openEmailLink(page, '/auth/confirm#token_hash=forged-token-hash-000&type=email');
    await page.getByRole('button', { name: 'Confirm my email' }).click();
    await expect(page).toHaveURL(/\/login\?error=link_invalid$/);
    expect(await sessionCookies(page.context())).toHaveLength(0);
  });
});

test('register, confirm by explicit click, sign in, refresh and sign out with secure cookies', async ({
  page,
  context,
}) => {
  const email = fictionalEmail('register');
  const password = fictionalPassword();

  // Registration: mismatched passwords are refused with a fixed message.
  await page.goto('/register');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password (at least 12 characters)').fill(password);
  await page.getByLabel('Confirm password').fill(`${password}x`);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(alert(page)).toHaveText('The two passwords don’t match.');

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
  await expect(alert(page)).toHaveText('Confirm your email first: use the link we sent you.');

  // The link carries its token in the fragment; opening it alone signs no one in.
  const link = await emailLink(email, 'email');
  expect(new URL(link).pathname).toBe('/auth/confirm');
  expect(new URL(link).search).toBe('');
  await openEmailLink(page, link);
  expect(await sessionCookies(context)).toHaveLength(0);
  await page.getByRole('button', { name: 'Confirm my email' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('link', { name: 'Account' })).toBeVisible();
  const first = await expectCookiePolicy(context);
  // Scripts can never read the session.
  expect(await page.evaluate(() => document.cookie)).not.toMatch(/sb-.*-auth-token/);
  // The link works once, and a failed reuse leaves the session as it was.
  await followEmailLink(page, link);
  await expect(page).toHaveURL(/\/login\?error=link_invalid$/);
  expect(await signedInEmail(page)).toBe(email);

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
  await expect(status(page)).toHaveText('You are signed out.');
  expect(await sessionCookies(context)).toHaveLength(0);
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);

  // Password sign-in works and sets the same cookie policy.
  await signInThroughUi(page, email, password);
  await expect(page).toHaveURL(/\/$/);
  await expectCookiePolicy(context);
});

test('a link for another account: opening or cancelling changes nothing; switching is explicit', async ({
  browser,
  page,
  context,
}) => {
  const a = await createConfirmedUser('owner');
  await signInThroughUi(page, a.email, a.password);
  const elsewhere = await browser.newContext();
  const b = await registerElsewhere(elsewhere, 'switch');
  await elsewhere.close();

  // Opening B's link while signed in as A: a warning, no change.
  await openEmailLink(page, b.link);
  await expect(alert(page)).toContainText(`You are signed in as ${a.email}.`);
  expect(await signedInEmail(page)).toBe(a.email);

  // Cancelling keeps A signed in and leaves the link unused.
  await openEmailLink(page, b.link);
  await page.getByRole('link', { name: 'Cancel' }).click();
  await expect(page).toHaveURL(/\/$/);
  expect(await signedInEmail(page)).toBe(a.email);

  // A forged link, even when the person continues, leaves A signed in.
  await openEmailLink(page, '/auth/confirm#token_hash=forged-token-hash-000&type=email');
  await page.getByRole('button', { name: `Sign out of ${a.email} and continue` }).click();
  await expect(page).toHaveURL(/\/login\?error=link_invalid$/);
  expect(await signedInEmail(page)).toBe(a.email);

  // Explicit switch: A's session on this device ends server-side and B is signed in.
  const aCookies = await sessionCookies(context);
  await openEmailLink(page, b.link);
  await page.getByRole('button', { name: `Sign out of ${a.email} and continue` }).click();
  await expect(page).toHaveURL(/\/$/);
  expect(await signedInEmail(page)).toBe(b.email);
  await expectCookiePolicy(context);

  // A's replaced session was revoked: its cookies cannot be refreshed.
  const replay = await browser.newContext();
  await replay.addCookies(aCookies);
  await expireStoredSession(replay);
  const replayPage = await replay.newPage();
  await replayPage.goto('/account');
  await expect(replayPage).toHaveURL(/\/login$/);
  await replay.close();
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
  await expect(status(page)).toHaveText('You are signed out on every device.');

  // The other device's access token may live until it expires; its next refresh is refused.
  await expireStoredSession(other);
  await otherPage.goto('/account');
  await expect(otherPage).toHaveURL(/\/login$/);
  await other.close();
});

test('password recovery: explicit link, new password, other sessions signed out', async ({
  browser,
  page,
  context,
}) => {
  const { email, password } = await createConfirmedUser('recover');
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await signInThroughUi(otherPage, email, password);

  // The same answer for any address (no account enumeration).
  await requestReset(page, fictionalEmail('nobody'));
  await requestReset(page, email);

  const link = await emailLink(email, 'recovery');
  await openEmailLink(page, link);
  expect(await sessionCookies(context)).toHaveLength(0);
  await page.getByRole('button', { name: 'Continue to choose a new password' }).click();
  await expect(page).toHaveURL(/\/reset-password$/);
  await expectCookiePolicy(context);

  const next = fictionalPassword();
  await page.getByLabel('New password (at least 12 characters)').fill(next);
  await page.getByLabel('Confirm new password').fill(next);
  await page.getByRole('button', { name: 'Save new password' }).click();
  await expect(page).toHaveURL(/\/account\?updated=password$/);
  await expect(status(page)).toHaveText('Password changed. Other devices were signed out.');

  // The other session can no longer refresh; the recovery link was single-use.
  await expireStoredSession(other);
  await otherPage.goto('/account');
  await expect(otherPage).toHaveURL(/\/login$/);
  await other.close();
  await followEmailLink(page, link);
  await expect(page).toHaveURL(/\/login\?error=link_invalid$/);

  // Old password refused; new password works.
  await page.goto('/account');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(alert(page)).toHaveText(
    'That email and password don’t match an account we can sign in.',
  );
  await signInThroughUi(page, email, next);
  await expect(page).toHaveURL(/\/$/);
});

test('a superseded recovery link is refused; the newest one works', async ({ page }) => {
  const { email } = await createConfirmedUser('superseded');
  await requestReset(page, email);
  await expect.poll(() => recoveryLinks(email).then((l) => l.length)).toBe(1);
  // Local Auth sends at most one email per address per second (max_frequency): ask again until
  // a second link has actually been issued, so the first is superseded.
  await expect
    .poll(async () => {
      await requestReset(page, email);
      return (await recoveryLinks(email)).length;
    })
    .toBe(2);
  const [newest, oldest] = await recoveryLinks(email);
  await followEmailLink(page, oldest);
  await expect(page).toHaveURL(/\/login\?error=link_invalid$/);
  expect(await sessionCookies(page.context())).toHaveLength(0);
  await followEmailLink(page, newest);
  await expect(page).toHaveURL(/\/reset-password$/);
});

test.describe('when the provider fails to revoke', () => {
  test('local sign-out: this device is signed out and the page says revocation is unconfirmed', async ({
    browser,
    page,
    context,
  }) => {
    const { email, password } = await createConfirmedUser('fail-local');
    await signInThroughUi(page, email, password);
    const before = await sessionCookies(context);
    await failSignOut(email, 'local');

    await page.goto('/account');
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page).toHaveURL(/\/login\?signed_out=local_unconfirmed$/);
    await expect(alert(page)).toHaveText(
      'You are signed out on this device, but we couldn’t confirm that your session was ended on our server. Sign in and sign out again, or change your password if this was a shared device.',
    );
    await expect(status(page)).toHaveCount(0);
    expect(await sessionCookies(context)).toHaveLength(0);
    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/);

    // Why the message is worded so: the session really was not revoked and still refreshes.
    const replay = await browser.newContext();
    await replay.addCookies(before);
    await expireStoredSession(replay);
    const replayPage = await replay.newPage();
    await replayPage.goto('/account');
    await expect(replayPage).toHaveURL(/\/account$/);

    // Once the provider answers again, signing out revokes as normal.
    await clearSignOutFailures();
    await replayPage.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(replayPage).toHaveURL(/\/login\?signed_out=local$/);
    await replay.close();
    await signInThroughUi(page, email, password);
    await expect(page).toHaveURL(/\/$/);
  });

  test('global sign-out: this device is signed out and other devices are reported still signed in', async ({
    browser,
    page,
    context,
  }) => {
    const { email, password } = await createConfirmedUser('fail-global');
    await signInThroughUi(page, email, password);
    const other = await browser.newContext();
    const otherPage = await other.newPage();
    await signInThroughUi(otherPage, email, password);
    await failSignOut(email, 'global');

    await page.goto('/account');
    await page.getByRole('button', { name: 'Sign out of all devices' }).click();
    await expect(page).toHaveURL(/\/login\?signed_out=global_failed$/);
    await expect(alert(page)).toHaveText(
      'You are signed out on this device, but we couldn’t sign out your other devices. Sign in and choose “Sign out of all devices” again, or change your password.',
    );
    expect(await sessionCookies(context)).toHaveLength(0);

    // The other device is, as reported, still signed in after a refresh.
    await expireStoredSession(other);
    await otherPage.goto('/account');
    await expect(otherPage).toHaveURL(/\/account$/);

    // Retrying once the provider answers revokes it.
    await clearSignOutFailures();
    await otherPage.getByRole('button', { name: 'Sign out of all devices' }).click();
    await expect(otherPage).toHaveURL(/\/login\?signed_out=global$/);
    await other.close();
  });

  test('password change: the new password stands and the failed sign-out of others is reported', async ({
    browser,
    page,
  }) => {
    const { email, password } = await createConfirmedUser('fail-others');
    const other = await browser.newContext();
    const otherPage = await other.newPage();
    await signInThroughUi(otherPage, email, password);
    await signInThroughUi(page, email, password);
    await failSignOut(email, 'others');

    const next = fictionalPassword();
    await page.goto('/reset-password');
    await page.getByLabel('New password (at least 12 characters)').fill(next);
    await page.getByLabel('Confirm new password').fill(next);
    await page.getByRole('button', { name: 'Save new password' }).click();
    await expect(page).toHaveURL(/\/account\?updated=password&others=failed$/);
    await expect(status(page)).toHaveText('Password changed.');
    await expect(alert(page)).toHaveText(
      'We couldn’t confirm that your other devices were signed out. Choose “Sign out of all devices” below to make sure.',
    );

    // Observed Supabase Auth behaviour: changing the password already revokes the other sessions,
    // so the extra sign-out is a second safeguard and the message claims only what is unconfirmed.
    await expireStoredSession(other);
    await otherPage.goto('/account');
    await expect(otherPage).toHaveURL(/\/login$/);
    await other.close();
    await clearSignOutFailures();
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(alert(page)).toHaveText(
      'That email and password don’t match an account we can sign in.',
    );
    await signInThroughUi(page, email, next);
  });
});

/** Recovery links in the local mail catcher for this address, newest first. */
async function recoveryLinks(email: string) {
  const mailpit = process.env.E2E_MAILPIT_URL!.replace(/\/$/, '');
  const res = await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`);
  const { messages = [] } = (await res.json()) as { messages?: { ID: string }[] };
  const links: string[] = [];
  for (const m of messages) {
    const { HTML = '' } = (await (await fetch(`${mailpit}/api/v1/message/${m.ID}`)).json()) as {
      HTML?: string;
    };
    const href = /href="([^"]*\/auth\/confirm#[^"]*type=recovery[^"]*)"/.exec(HTML)?.[1];
    if (href) links.push(href.replace(/&amp;/g, '&'));
  }
  return links;
}
