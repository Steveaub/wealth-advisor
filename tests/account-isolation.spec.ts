import { expect, test, type Page } from '@playwright/test';
import { TEST_IDS as T } from '../src/lib/testids';
import { emergencyConfirmed } from '../src/test/eval/starts';
import { accountStateKey, createConfirmedUser, signInThroughUi } from './fixtures/auth';

/**
 * S2 interim containment: two fictional accounts sharing one browser never load or display each
 * other's plan, a stale tab resets when another tab changes account, and the pre-account browser
 * notes are kept untouched without being attached to anyone.
 */
test.use({ storageState: { cookies: [], origins: [] } });

const LEGACY_KEY = 'wealth-advisor:state';
const tabStateKeys = (page: Page) =>
  page.evaluate(() =>
    Object.keys(sessionStorage).filter((k) => k.startsWith('wealth-advisor:state:account:')),
  );

async function loadDemoPlan(page: Page) {
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByTestId(T.loadDemoHousehold).click();
  await expect(page.getByTestId(T.chatInput)).toBeAttached();
}

async function signOut(page: Page) {
  await page.goto('/account');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(/\/login\?signed_out=local$/);
}

test('two accounts in one browser: no shared plan, legacy notes kept and never loaded', async ({
  page,
  context,
}) => {
  const a = await createConfirmedUser('isolation-a');
  const b = await createConfirmedUser('isolation-b');
  // Notes saved by the pre-account demo in this browser.
  const legacy = JSON.stringify(emergencyConfirmed());
  await page.goto('/login');
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [LEGACY_KEY, legacy]);

  // A signs in: the legacy notes are not loaded, and the page says why.
  await signInThroughUi(page, a.email, a.password);
  await expect(page.getByTestId(T.fictionalConsent)).toBeVisible();
  await expect(page.locator('[role=status]').first()).toContainText(
    'were not added to your account',
  );
  await loadDemoPlan(page);
  const aKey = await accountStateKey(context);
  await expect.poll(() => tabStateKeys(page)).toEqual([aKey]);
  // A's plan survives a reload in this tab.
  await page.reload();
  await expect(page.getByTestId(T.chatInput)).toBeAttached();

  // Signing out clears this tab's copy; the legacy notes stay exactly as they were.
  await signOut(page);
  await expect.poll(() => tabStateKeys(page)).toEqual([]);

  // B signs in on the same tab: a fresh start, nothing of A's.
  await signInThroughUi(page, b.email, b.password);
  await expect(page.getByTestId(T.fictionalConsent)).toBeVisible();
  await expect(page.getByTestId(T.chatInput)).toHaveCount(0);
  expect(await tabStateKeys(page)).not.toContain(aKey);
  expect(await page.evaluate((k) => localStorage.getItem(k), LEGACY_KEY)).toBe(legacy);

  // A signs back in: A's earlier tab copy was cleared at sign-out, so it is not restored either.
  await signOut(page);
  await signInThroughUi(page, a.email, a.password);
  await expect(page.getByTestId(T.fictionalConsent)).toBeVisible();
});

test('a stale tab resets when another tab switches accounts', async ({ page, context }) => {
  const a = await createConfirmedUser('stale-a');
  const b = await createConfirmedUser('stale-b');
  await signInThroughUi(page, a.email, a.password);
  await loadDemoPlan(page);
  const aKey = await accountStateKey(context);

  // Another tab signs A out and B in.
  const other = await context.newPage();
  await signOut(other);
  await signInThroughUi(other, b.email, b.password);

  // The first tab dropped A's plan when A signed out (it reloads to sign-in) and again when B
  // signed in; it never displays or saves A's state, and as B it starts fresh.
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByTestId(T.chatInput)).toHaveCount(0);
  expect(await tabStateKeys(page)).not.toContain(aKey);
  await page.goto('/');
  await expect(page.getByTestId(T.fictionalConsent)).toBeVisible();
  expect(await tabStateKeys(page)).not.toContain(aKey);
  await other.close();
});

test('a stale tab of the same account is not reset when another tab reloads', async ({
  page,
  context,
}) => {
  const a = await createConfirmedUser('same-a');
  await signInThroughUi(page, a.email, a.password);
  await loadDemoPlan(page);
  const other = await context.newPage();
  await other.goto('/account');
  await page.bringToFront();
  await expect(page.getByTestId(T.chatInput)).toBeAttached();
  await other.close();
});
