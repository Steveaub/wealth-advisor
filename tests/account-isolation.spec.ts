import { expect, test, type Page } from '@playwright/test';
import { TEST_IDS as T } from '../src/lib/testids';
import { emergencyConfirmed } from '../src/test/eval/starts';
import { createConfirmedUser, signInThroughUi } from './fixtures/auth';
import { expectSaved } from './fixtures/test';

/**
 * S3.3 account isolation in one browser: each account sees only its own saved plan, nothing
 * financial is kept in browser storage while signed in, a stale tab resets when another tab
 * changes account, and the pre-account browser notes are kept untouched without being attached
 * to anyone.
 */
test.use({ storageState: { cookies: [], origins: [] } });

const LEGACY_KEY = 'wealth-advisor:state';
const S2_TAB_KEY = 'wealth-advisor:state:account:0123456789abcdef0123456789abcdef';
const MARKER = 'A plan note only account A should ever see';

/** Every browser-storage key and value this origin holds, for both storages. */
const browserStorage = (page: Page) =>
  page.evaluate(() => ({
    session: Object.entries(sessionStorage),
    local: Object.entries(localStorage),
  }));

async function loadDemoPlan(page: Page) {
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByTestId(T.loadDemoHousehold).click();
  await expect(page.getByTestId(T.chatInput)).toBeAttached();
}

async function say(page: Page, text: string) {
  const tab = page.getByRole('tab', { name: 'Chat' });
  if (await tab.isVisible()) await tab.click();
  const before = await page.getByTestId(T.advisorBubble).count();
  await page.getByTestId(T.chatInput).fill(text);
  await page.getByTestId(T.chatSend).click();
  await expect(page.getByTestId(T.advisorBubble)).toHaveCount(before + 1);
}

async function signOut(page: Page) {
  await page.goto('/account');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(/\/login\?signed_out=local$/);
}

test('two accounts in one browser: own saved plans only, nothing financial in browser storage', async ({
  page,
}) => {
  const a = await createConfirmedUser('isolation-a');
  const b = await createConfirmedUser('isolation-b');
  // Notes saved by the pre-account demo, and an S2 interim tab copy, in this browser.
  const legacy = JSON.stringify(emergencyConfirmed());
  await page.goto('/login');
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [LEGACY_KEY, legacy]);
  await page.evaluate(([k, v]) => sessionStorage.setItem(k, v), [S2_TAB_KEY, legacy]);

  // A signs in: the legacy notes are not loaded, and the page says why; the S2 copy is removed.
  await signInThroughUi(page, a.email, a.password);
  await expect(page.getByTestId(T.fictionalConsent)).toBeVisible();
  await expect(page.getByText('were not added to your account')).toBeVisible();
  await loadDemoPlan(page);
  await say(page, MARKER);
  await expectSaved(page);

  // Saved to the account, not the browser: only the legacy notes and the account marker remain.
  const stored = await browserStorage(page);
  expect(stored.session).toEqual([]);
  expect(stored.local.map(([k]) => k).sort()).toEqual([
    'wealth-advisor:active-account',
    LEGACY_KEY,
  ]);
  expect(JSON.stringify(stored)).not.toContain(MARKER);

  // Signing out leaves nothing of A's plan on the page or in the browser.
  await signOut(page);
  await expect(page.getByText(MARKER)).toHaveCount(0);

  // B signs in on the same tab: a fresh start, nothing of A's.
  await signInThroughUi(page, b.email, b.password);
  await expectSaved(page);
  await expect(page.getByTestId(T.fictionalConsent)).toBeVisible();
  await expect(page.getByTestId(T.chatInput)).toHaveCount(0);
  await expect(page.getByText(MARKER)).toHaveCount(0);
  expect(await page.evaluate((k) => localStorage.getItem(k), LEGACY_KEY)).toBe(legacy);

  // A signs back in: A's saved plan is restored from the account.
  await signOut(page);
  await signInThroughUi(page, a.email, a.password);
  await expect(page.getByRole('log')).toContainText(MARKER);
  await expectSaved(page);
});

test('a stale tab resets when another tab switches accounts', async ({ page, context }) => {
  const a = await createConfirmedUser('stale-a');
  const b = await createConfirmedUser('stale-b');
  await signInThroughUi(page, a.email, a.password);
  await loadDemoPlan(page);
  await say(page, MARKER);
  await expectSaved(page);

  // Another tab signs A out and B in.
  const other = await context.newPage();
  await signOut(other);
  await signInThroughUi(other, b.email, b.password);

  // The first tab dropped A's plan when A signed out (it reloads to sign-in); it never displays
  // A's plan as B, and as B it starts fresh.
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByText(MARKER)).toHaveCount(0);
  await page.goto('/');
  await expectSaved(page);
  await expect(page.getByTestId(T.fictionalConsent)).toBeVisible();
  await expect(page.getByText(MARKER)).toHaveCount(0);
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
