import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  clearSignOutFailures,
  createConfirmedUser,
  emailLink,
  expectCookiePolicy,
  expireStoredSession,
  failRefresh,
  failSessionValidation,
  failSignOut,
  fictionalEmail,
  fictionalPassword,
  followEmailLink,
  openEmailLink,
  refreshRequestCount,
  sessionCookies,
  signedInEmail,
  signInThroughUi,
  storedRefreshToken,
  storedSessionId,
} from './fixtures/auth';
import { profileApi, seedProfile } from './fixtures/profile';
import { emptyAppState } from '../src/lib/state/contracts';
import { sameDocument } from '../src/lib/state/profile-document';

/** A fictional saved plan, to show that a transient Auth failure leaves it untouched. */
const PLAN = { ...emptyAppState(), turns: [{ role: 'user' as const, text: 'A fictional plan' }] };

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

/**
 * Keeps a tab from noticing an account change made in another tab (the client-side reset in
 * session-scope.tsx), so the test reaches the server-side check that must hold on its own:
 * this is the window between another tab's change and this tab's reaction, or a tab whose
 * scripts are not running.
 */
async function freezeTab(page: Page) {
  await page.addInitScript(() => {
    const stop = (e: Event) => e.stopImmediatePropagation();
    window.addEventListener('storage', stop, true);
    window.addEventListener('focus', stop, true);
    document.addEventListener('visibilitychange', stop, true);
  });
}

const SESSION_CHANGED =
  'You signed in or out in another tab or window, so nothing was changed. Check which account is signed in and try again.';

test.describe('a form rendered for one session never acts on another', () => {
  test('sign-out: a stale form does not sign out the account now signed in', async ({
    context,
    page,
  }) => {
    const a = await createConfirmedUser('bind-out-a');
    const b = await createConfirmedUser('bind-out-b');
    await freezeTab(page);
    await signInThroughUi(page, a.email, a.password);
    await page.goto('/account');

    // Another tab replaces A with B, then the stale form rendered for A is used.
    const other = await context.newPage();
    const switchTo = async (user: { email: string; password: string }) => {
      await other.goto('/account');
      await other.getByRole('button', { name: 'Sign out', exact: true }).click();
      await expect(other).toHaveURL(/\/login\?signed_out=local$/);
      await signInThroughUi(other, user.email, user.password);
    };
    await switchTo(b);
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(page).toHaveURL(/\/account\?error=session_changed$/);
    await expect(alert(page)).toHaveText(SESSION_CHANGED);
    expect(await signedInEmail(other)).toBe(b.email);

    // This page was just rendered for B. Another tab switches back to A; B's stale
    // "Sign out of all devices" must not sign A out anywhere.
    await switchTo(a);
    await page.getByRole('button', { name: 'Sign out of all devices' }).click();
    await expect(page).toHaveURL(/\/account\?error=session_changed$/);
    expect(await signedInEmail(other)).toBe(a.email);
    await other.close();
  });

  test('password change: a stale form does not change the password of the account now signed in', async ({
    context,
    page,
  }) => {
    const a = await createConfirmedUser('bind-pw-a');
    const b = await createConfirmedUser('bind-pw-b');
    await freezeTab(page);
    await signInThroughUi(page, a.email, a.password);
    await page.goto('/reset-password');

    const other = await context.newPage();
    await other.goto('/account');
    await other.getByRole('button', { name: 'Sign out', exact: true }).click();
    // Wait for the sign-out to land: a /login rendered before it is bound to the old session.
    await expect(other).toHaveURL(/\/login\?signed_out=local$/);
    await signInThroughUi(other, b.email, b.password);

    const next = fictionalPassword();
    await page.getByLabel('New password (at least 12 characters)').fill(next);
    await page.getByLabel('Confirm new password').fill(next);
    await page.getByRole('button', { name: 'Save new password' }).click();
    await expect(page).toHaveURL(/\/reset-password\?error=session_changed$/);
    await expect(alert(page)).toHaveText(SESSION_CHANGED);
    expect(await signedInEmail(other)).toBe(b.email);
    await other.close();

    // Neither password changed.
    for (const user of [a, b]) {
      const check = await context.browser()!.newContext();
      await signInThroughUi(await check.newPage(), user.email, user.password);
      await check.close();
    }
  });

  test('email link opened signed out: refused unused once someone signs in elsewhere', async ({
    browser,
    context,
    page,
  }) => {
    const a = await createConfirmedUser('bind-link-a');
    const elsewhere = await browser.newContext();
    const b = await registerElsewhere(elsewhere, 'bind-link-b');
    await elsewhere.close();
    await freezeTab(page);
    await openEmailLink(page, b.link);
    await expect(page.getByRole('button', { name: 'Confirm my email' })).toBeVisible();

    const other = await context.newPage();
    await signInThroughUi(other, a.email, a.password);

    await page.getByRole('button', { name: 'Confirm my email' }).click();
    await expect(page).toHaveURL(/\/login\?error=link_session_changed$/);
    await expect(alert(page)).toHaveText(
      'You signed in or out in another tab or window, so the link was not used. Open the link from your email again.',
    );
    expect(await signedInEmail(other)).toBe(a.email);

    // The link was not consumed: opened again, it names A and switches explicitly.
    await openEmailLink(page, b.link);
    await page.getByRole('button', { name: `Sign out of ${a.email} and continue` }).click();
    await expect(page).toHaveURL(/\/$/);
    expect(await signedInEmail(page)).toBe(b.email);
    await other.close();
  });

  test('email link opened as one account: refused unused after a switch to another', async ({
    browser,
    context,
    page,
  }) => {
    const a = await createConfirmedUser('bind-sw-a');
    const c = await createConfirmedUser('bind-sw-c');
    const elsewhere = await browser.newContext();
    const b = await registerElsewhere(elsewhere, 'bind-sw-b');
    await elsewhere.close();
    await freezeTab(page);
    await signInThroughUi(page, a.email, a.password);
    await openEmailLink(page, b.link);

    const other = await context.newPage();
    await other.goto('/account');
    await other.getByRole('button', { name: 'Sign out', exact: true }).click();
    // Wait for the sign-out to land: a /login rendered before it is bound to the old session.
    await expect(other).toHaveURL(/\/login\?signed_out=local$/);
    await signInThroughUi(other, c.email, c.password);

    // The page still says A; continuing must not sign C out or use the link.
    await page.getByRole('button', { name: `Sign out of ${a.email} and continue` }).click();
    await expect(page).toHaveURL(/\/login\?error=link_session_changed$/);
    expect(await signedInEmail(other)).toBe(c.email);
    await openEmailLink(page, b.link);
    await page.getByRole('button', { name: `Sign out of ${c.email} and continue` }).click();
    await expect(page).toHaveURL(/\/$/);
    expect(await signedInEmail(page)).toBe(b.email);
    await other.close();
  });

  test('a confirmation POST without an exact same-origin Origin is refused before the token is used', async ({
    browser,
    page,
    playwright,
  }) => {
    const elsewhere = await browser.newContext();
    const b = await registerElsewhere(elsewhere, 'origin');
    await elsewhere.close();
    // Capture the browser's own submission (without letting it reach the server), then replay it
    // outside the browser, where the Origin header can really be omitted or forged.
    await openEmailLink(page, b.link);
    const appOrigin = new URL(page.url()).origin;
    let captured: { headers: Record<string, string>; body: Buffer } | null = null;
    await page.route('**/auth/confirm', async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      captured = { headers: route.request().headers(), body: route.request().postDataBuffer()! };
      await route.abort();
    });
    await page.getByRole('button', { name: 'Confirm my email' }).click();
    await expect.poll(() => captured).not.toBeNull();
    await page.unroute('**/auth/confirm');
    const { headers, body } = captured!;
    expect(headers['next-action']).toBeTruthy();

    for (const origin of [null, 'null', 'https://evil.example.test', `${appOrigin}.evil.test`]) {
      const api = await playwright.request.newContext({ baseURL: appOrigin });
      const replay: Record<string, string> = {
        'next-action': headers['next-action'],
        'content-type': headers['content-type'],
        accept: 'text/x-component',
      };
      if (origin) replay.origin = origin;
      const res = await api.post('/auth/confirm', { headers: replay, data: body, maxRedirects: 0 });
      // Nothing is ever signed in. A missing Origin reaches the action, because the framework
      // tolerates it, and the action refuses it itself; a "null" or foreign Origin is refused
      // by the framework first.
      expect(res.headers()['set-cookie'] ?? '', String(origin)).not.toMatch(/sb-.+-auth-token=/);
      if (origin === null)
        expect(res.headers()['x-action-redirect']).toMatch(/^\/login\?error=request_refused;/);
      else expect(res.status(), origin).toBeGreaterThanOrEqual(400);
      await api.dispose();
    }
    expect(await sessionCookies(page.context())).toHaveLength(0);

    // The token was never consumed: the real, same-origin click still works.
    await page.goto('about:blank');
    await followEmailLink(page, b.link);
    await expect(page).toHaveURL(/\/$/);
    expect(await signedInEmail(page)).toBe(b.email);
  });
});

test.describe('account switching keeps the existing session until the new one is established', () => {
  test('if the new session cannot be established, the old one stays signed in and usable', async ({
    browser,
    context,
    page,
  }) => {
    const a = await createConfirmedUser('stage-a');
    await signInThroughUi(page, a.email, a.password);
    const elsewhere = await browser.newContext();
    const b = await registerElsewhere(elsewhere, 'stage-b');
    await elsewhere.close();
    const before = (await sessionCookies(context)).map((c) => [c.name, c.value]);
    await failSessionValidation(b.email);

    await openEmailLink(page, b.link);
    await page.getByRole('button', { name: `Sign out of ${a.email} and continue` }).click();
    await expect(page).toHaveURL(/\/account\?error=link_confirmed_signin$/);
    await expect(alert(page)).toHaveText(
      'Your email address is confirmed, but we couldn’t sign you in with the link. Nothing else changed on this device. Sign in with your password.',
    );
    expect((await sessionCookies(context)).map((c) => [c.name, c.value])).toEqual(before);
    expect(await signedInEmail(page)).toBe(a.email);

    // A's session was not revoked: it still refreshes.
    await expireStoredSession(context);
    expect(await signedInEmail(page)).toBe(a.email);

    // Recovery path: the token is used, but B's address is confirmed and B signs in normally.
    await clearSignOutFailures();
    await followEmailLink(page, b.link);
    await expect(page).toHaveURL(/\/login\?error=link_invalid$/);
    expect(await signedInEmail(page)).toBe(a.email);
    const check = await browser.newContext();
    await signInThroughUi(await check.newPage(), b.email, b.password);
    await check.close();
  });

  test('a recovery link that cannot establish a session leaves a signed-out browser signed out', async ({
    page,
    context,
  }) => {
    const { email } = await createConfirmedUser('stage-recover');
    await requestReset(page, email);
    const link = await emailLink(email, 'recovery');
    await failSessionValidation(email);
    await followEmailLink(page, link);
    await expect(page).toHaveURL(/\/login\?error=link_used_retry$/);
    await expect(alert(page)).toHaveText(
      'This reset link was used, but we couldn’t sign you in with it. Nothing else changed on this device. Request a new reset link.',
    );
    expect(await sessionCookies(context)).toHaveLength(0);
  });

  test('if the previous session cannot be retired, the switch is reported honestly', async ({
    browser,
    context,
    page,
  }) => {
    const a = await createConfirmedUser('retire-a');
    await signInThroughUi(page, a.email, a.password);
    const aCookies = await sessionCookies(context);
    const elsewhere = await browser.newContext();
    const b = await registerElsewhere(elsewhere, 'retire-b');
    await elsewhere.close();
    await failSignOut(a.email, 'local');

    await openEmailLink(page, b.link);
    await page.getByRole('button', { name: `Sign out of ${a.email} and continue` }).click();
    await expect(page).toHaveURL(/\/account\?previous=unconfirmed$/);
    await expect(alert(page)).toHaveText(
      'You are now signed in with the account from your email link. We couldn’t confirm that the previous account’s session was ended on our server, though it is signed out on this device. Sign in to that account and choose “Sign out of all devices” to make sure.',
    );
    expect(await signedInEmail(page)).toBe(b.email);
    await expectCookiePolicy(context);

    // As reported, A's session was not ended and still refreshes elsewhere.
    const replay = await browser.newContext();
    await replay.addCookies(aCookies);
    await expireStoredSession(replay);
    const replayPage = await replay.newPage();
    await replayPage.goto('/account');
    await expect(replayPage).toHaveURL(/\/account$/);
    await replay.close();
  });
});

test.describe('password sign-in while signed in (defined account switching)', () => {
  test('signing in as another account replaces this session and retires the previous one', async ({
    browser,
    context,
    page,
  }) => {
    const a = await createConfirmedUser('pw-switch-a');
    const b = await createConfirmedUser('pw-switch-b');
    await signInThroughUi(page, a.email, a.password);
    const aCookies = await sessionCookies(context);

    await page.goto('/login');
    await expect(page.locator('main section p').nth(1)).toHaveText(
      `You are signed in as ${a.email}. Signing in again, with this or another account, signs ${a.email} out on this device first.`,
    );
    await signInThroughUi(page, b.email, b.password);
    await expect(page).toHaveURL(/\/$/);
    expect(await signedInEmail(page)).toBe(b.email);
    await expectCookiePolicy(context);

    // A's session was ended on the server, not only removed from this device.
    const replay = await browser.newContext();
    await replay.addCookies(aCookies);
    await expireStoredSession(replay);
    const replayPage = await replay.newPage();
    await replayPage.goto('/account');
    await expect(replayPage).toHaveURL(/\/login$/);
    await replay.close();
  });

  test('a failed sign-in while signed in changes nothing', async ({ context, page }) => {
    const a = await createConfirmedUser('pw-fail-a');
    const b = await createConfirmedUser('pw-fail-b');
    await signInThroughUi(page, a.email, a.password);
    const before = (await sessionCookies(context)).map((c) => [c.name, c.value]);

    await page.goto('/login');
    await page.getByLabel('Email').fill(b.email);
    await page.getByLabel('Password').fill(`${b.password}-wrong`);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/login\?error=invalid_credentials$/);
    expect((await sessionCookies(context)).map((c) => [c.name, c.value])).toEqual(before);
    expect(await signedInEmail(page)).toBe(a.email);
  });

  test('if the previous session cannot be retired, the switch is reported honestly', async ({
    browser,
    context,
    page,
  }) => {
    const a = await createConfirmedUser('pw-retire-a');
    const b = await createConfirmedUser('pw-retire-b');
    await signInThroughUi(page, a.email, a.password);
    const aCookies = await sessionCookies(context);
    await failSignOut(a.email, 'local');

    await signInThroughUi(page, b.email, b.password);
    await expect(page).toHaveURL(/\/account\?previous=unconfirmed_password$/);
    await expect(alert(page)).toHaveText(
      'You are now signed in. We couldn’t confirm that the session previously on this device was ended on our server, though it is signed out here. Sign in to that account and choose “Sign out of all devices” to make sure.',
    );
    expect(await signedInEmail(page)).toBe(b.email);

    // As reported, A's session was not ended and still refreshes elsewhere.
    const replay = await browser.newContext();
    await replay.addCookies(aCookies);
    await expireStoredSession(replay);
    const replayPage = await replay.newPage();
    await replayPage.goto('/account');
    await expect(replayPage).toHaveURL(/\/account$/);
    await replay.close();
  });
});

test.describe('a stale password sign-in form never replaces or retires the session now present', () => {
  /** Fills and sends the sign-in form already open in this tab (no reload). */
  async function sendStaleSignIn(page: Page, user: { email: string; password: string }) {
    await page.getByLabel('Email').fill(user.email);
    await page.getByLabel('Password').fill(user.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/login\?error=session_changed$/);
    await expect(alert(page)).toHaveText(SESSION_CHANGED);
  }
  const cookiePairs = async (context: BrowserContext) =>
    (await sessionCookies(context)).map((c) => [c.name, c.value]);

  test('rendered signed out, sent after another tab signed in: refused, that session kept', async ({
    context,
    page,
  }) => {
    const a = await createConfirmedUser('stale-in-a');
    const b = await createConfirmedUser('stale-in-b');
    await freezeTab(page);
    await page.goto('/login');

    const other = await context.newPage();
    await signInThroughUi(other, a.email, a.password);
    const intervening = await cookiePairs(context);

    // Valid credentials for B, on a form rendered for the signed-out state.
    await sendStaleSignIn(page, b);
    expect(await cookiePairs(context)).toEqual(intervening);
    expect(await signedInEmail(other)).toBe(a.email);
    // A's session was not retired: it still refreshes.
    await expireStoredSession(context);
    expect(await signedInEmail(other)).toBe(a.email);
    await other.close();
  });

  test('rendered as A, sent after another tab switched to B: refused, B kept and not retired', async ({
    context,
    page,
  }) => {
    const a = await createConfirmedUser('stale-sw-a');
    const b = await createConfirmedUser('stale-sw-b');
    const c = await createConfirmedUser('stale-sw-c');
    await freezeTab(page);
    await signInThroughUi(page, a.email, a.password);
    await page.goto('/login');

    const other = await context.newPage();
    await signInThroughUi(other, b.email, b.password);
    const intervening = await cookiePairs(context);

    await sendStaleSignIn(page, c);
    expect(await cookiePairs(context)).toEqual(intervening);
    expect(await signedInEmail(other)).toBe(b.email);
    await expireStoredSession(context);
    expect(await signedInEmail(other)).toBe(b.email);
    await other.close();
  });

  test('rendered as A, sent after another tab signed out: refused, still signed out', async ({
    context,
    page,
  }) => {
    const a = await createConfirmedUser('stale-out-a');
    await freezeTab(page);
    await signInThroughUi(page, a.email, a.password);
    await page.goto('/login');

    const other = await context.newPage();
    await other.goto('/account');
    await other.getByRole('button', { name: 'Sign out', exact: true }).click();
    await expect(other).toHaveURL(/\/login\?signed_out=local$/);

    await sendStaleSignIn(page, a);
    expect(await sessionCookies(context)).toHaveLength(0);
    await other.close();
  });
});

test.describe('a transient or unrecognized refresh failure is never a sign-out', () => {
  for (const [status, label] of [
    [409, 'same-session refresh contention (409)'],
    [400, 'a 4xx refusal with an unrecognized code'],
  ] as const)
    test(`${label}: 503, cookies and stored plan kept, then the same session recovers`, async ({
      context,
      page,
    }) => {
      const { email, password } = await createConfirmedUser(`refresh-${status}`);
      await signInThroughUi(page, email, password);
      await seedProfile(page, PLAN);
      await expireStoredSession(context);
      const before = (await sessionCookies(context)).map((c) => [c.name, c.value]);
      const sessionId = await storedSessionId(context);
      const disarm = await failRefresh(context, status);

      const res = await page.goto('/account');
      expect(res?.status()).toBe(503);
      expect(res?.headers()['retry-after']).toBe('2');
      await expect(page.locator('body')).toHaveText(
        'We couldn’t check your sign-in just now. Your session on this device was not cleared. Try again in a moment.',
      );
      expect((await sessionCookies(context)).map((c) => [c.name, c.value])).toEqual(before);

      // APIs answer 503 (unavailable), never 401 (signed out).
      const api = await page.request.post('/api/advisor', { data: {} });
      expect(api.status()).toBe(503);
      expect(await api.json()).toMatchObject({ code: 'auth_unavailable' });

      // Once refresh works again the same session continues, with its saved plan intact.
      await disarm();
      expect(await signedInEmail(page)).toBe(email);
      const saved = await profileApi(page).get();
      expect(sameDocument((saved.body as { state: unknown }).state, PLAN)).toBe(true);
      // It is the same Auth session, refreshed (not a new sign-in).
      expect(await storedSessionId(context)).toBe(sessionId);
    });
});

test.describe('authentication response budget (S3.2b-1)', () => {
  /** Opens /account and reports the status and elapsed time, with a redirect to /login as 307. */
  async function openAccount(page: Page) {
    const started = Date.now();
    const res = await page.goto('/account');
    const ms = Date.now() - started;
    const status = new URL(page.url()).pathname === '/login' ? 307 : (res?.status() ?? 0);
    return { status, ms };
  }

  test('a hung refresh answers 503 within the budget, keeps the session, and then recovers (T-B1)', async ({
    context,
    page,
  }) => {
    const { email, password } = await createConfirmedUser('budget-hold');
    await signInThroughUi(page, email, password);
    // No app page stays live while the fault is armed: a page's own background requests are
    // separate checks with their own budgets, and would blur the per-check request count.
    await page.goto('about:blank');
    await expireStoredSession(context);
    const before = (await sessionCookies(context)).map((c) => [c.name, c.value]);
    const sessionId = await storedSessionId(context);
    const token = await storedRefreshToken(context);
    const disarm = await failRefresh(context, 'hold');
    try {
      const { status, ms } = await openAccount(page);
      expect(status).toBe(503);
      // The 8 s phase deadline, plus page-load overhead; never auth-js's 30 s backoff.
      expect(ms).toBeLessThan(10_000);
      await expect(page.locator('body')).toHaveText(
        'We couldn’t check your sign-in just now. Your session on this device was not cleared. Try again in a moment.',
      );
      expect((await sessionCookies(context)).map((c) => [c.name, c.value])).toEqual(before);
      // One check: at most two refresh requests, SDK and app retries together.
      expect(await refreshRequestCount(token)).toBeLessThanOrEqual(2);

      const api = await page.request.post('/api/advisor', { data: {} });
      expect(api.status()).toBe(503);
      expect(await api.json()).toMatchObject({ code: 'auth_unavailable' });
    } finally {
      await disarm();
    }
    expect(await signedInEmail(page)).toBe(email);
    expect(await storedSessionId(context)).toBe(sessionId);
  });

  test('an interrupted refresh that Auth may have rotated is never a sign-out without an authoritative answer (T-B4, T-B5)', async ({
    context,
    page,
  }, testInfo) => {
    test.slow();
    const { email, password } = await createConfirmedUser('budget-withhold');
    await signInThroughUi(page, email, password);
    await page.goto('about:blank');
    await expireStoredSession(context);
    const old = await sessionCookies(context);
    const token = await storedRefreshToken(context);
    const disarm = await failRefresh(context, 'withhold-once');
    const observed: string[] = [];
    try {
      // T-B4: the first refresh reaches Auth but its answer is lost; the SDK's one remaining
      // attempt then proceeds within the same 8 s phase. Recovery is best-effort.
      const first = await openAccount(page);
      observed.push(`interrupted check: ${first.status} in ${first.ms} ms`);
      expect([200, 503]).toContain(first.status);
      expect(first.ms).toBeLessThan(10_000);
      expect(await refreshRequestCount(token)).toBeLessThanOrEqual(2);
      if (first.status === 503)
        expect((await sessionCookies(context)).map((c) => [c.name, c.value])).toEqual(
          old.map((c) => [c.name, c.value]),
        );

      // T-B5: the browser presents the old refresh token again, at once and after 12 s. The
      // outcome follows Auth's actual answer; the app never infers it from elapsed time.
      for (const wait of [0, 12_000]) {
        await page.goto('about:blank');
        await context.clearCookies();
        await context.addCookies(old);
        if (wait) await page.waitForTimeout(wait);
        const counted = await refreshRequestCount(token);
        const again = await openAccount(page);
        observed.push(`old token after ${wait} ms: ${again.status} in ${again.ms} ms`);
        expect([200, 307, 503]).toContain(again.status);
        expect(again.ms).toBeLessThan(10_000);
        expect((await refreshRequestCount(token)) - counted).toBeLessThanOrEqual(2);
      }
    } finally {
      await disarm();
      // The provider's actual behavior is recorded, not assumed (spec §3.1).
      testInfo.annotations.push({
        type: 'observed provider behavior',
        description: observed.join('; '),
      });
      console.log(`[S3.2b-1 T-B4/T-B5] ${observed.join('; ')}`);
    }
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
