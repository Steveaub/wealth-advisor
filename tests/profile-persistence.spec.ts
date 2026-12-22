import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';
import { TEST_IDS as T } from '../src/lib/testids';
import { createConfirmedUser, signInThroughUi, storedSessionId } from './fixtures/auth';
import { holdLock, profileRow, sql } from './fixtures/profile';
import { expectSaved } from './fixtures/test';

/**
 * S3.3 client persistence, end to end against the real local stack: restore, saving, other tabs
 * and devices, conflicts, unknown outcomes (lost responses injected between the page and the
 * app), confirmed rollbacks, session end, and starting fresh. A write is never resent unless the
 * person chooses to; every PUT and DELETE the page makes is counted.
 */
test.use({ storageState: { cookies: [], origins: [] } });
// Layout-independent; the shared journeys cover the phone layout.
test.skip(({ isMobile }) => isMobile, 'desktop only');

const state = (page: Page) => page.getByTestId(T.saveStatus);

async function signedIn(page: Page, label: string) {
  const user = await createConfirmedUser(label);
  await signInThroughUi(page, user.email, user.password);
  await expectSaved(page);
  return user;
}

async function startDemo(page: Page) {
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByTestId(T.loadDemoHousehold).click();
  await expect(page.getByTestId(T.chatInput)).toBeAttached();
  await expectSaved(page);
}

async function say(page: Page, text: string) {
  const before = await page.getByTestId(T.advisorBubble).count();
  await page.getByTestId(T.chatInput).fill(text);
  await page.getByTestId(T.chatSend).click();
  await expect(page.getByTestId(T.advisorBubble)).toHaveCount(before + 1);
}

const log = (page: Page) => page.getByRole('log');

/** Counts the page's profile writes. */
function countWrites(page: Page) {
  const writes: string[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/api/profile') && r.method() !== 'GET') writes.push(r.method());
  });
  return writes;
}

/** Simulates returning to a tab: the app re-reads on window focus. */
const returnTo = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('focus')));

/** Holds the page's next profile request of `method` until `release()`, then lets it through. */
async function holdNextWrite(page: Page, method: 'GET' | 'PUT' | 'DELETE') {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let held = false;
  await page.route('**/api/profile', async (route: Route) => {
    if (held || route.request().method() !== method) return route.continue();
    held = true;
    await gate;
    await route.continue();
  });
  return release;
}

async function secondTab(context: BrowserContext) {
  const other = await context.newPage();
  await other.goto('/');
  await expectSaved(other);
  return other;
}

test('a saved plan is restored after a reload and on another device', async ({ page, browser }) => {
  const user = await signedIn(page, 'persist-restore');
  await startDemo(page);
  await say(page, 'Note for later: restore me');
  await expectSaved(page);

  await page.reload();
  await expect(log(page)).toContainText('Note for later: restore me');
  await expectSaved(page);

  // Another device: a separate browser context signing in to the same account.
  const device = await browser.newContext();
  const phone = await device.newPage();
  await signInThroughUi(phone, user.email, user.password);
  await expect(log(phone)).toContainText('Note for later: restore me');
  await device.close();
});

test('another tab’s save is shown on return when nothing here is unsaved', async ({
  page,
  context,
}) => {
  await signedIn(page, 'persist-tabs');
  await startDemo(page);
  const other = await secondTab(context);
  await say(page, 'Written in the first tab');
  await expectSaved(page);

  await returnTo(other);
  await expect(log(other)).toContainText('Written in the first tab');
  await expect(
    other.getByText('Updated with changes saved on another tab or device.'),
  ).toBeVisible();
  await expectSaved(other);
});

test('concurrent edits: the saved version is shown before the person chooses to replace it', async ({
  page,
  context,
}) => {
  const user = await signedIn(page, 'persist-conflict-mine');
  await startDemo(page);
  const other = await secondTab(context);
  const release = await holdNextWrite(other, 'PUT');
  await say(other, 'Edit from the second tab');
  await say(page, 'Edit from the first tab');
  await expectSaved(page);
  const afterFirst = profileRow(user.email);

  release();
  await expect(state(other)).toHaveAttribute('data-state', 'conflict');
  await expect(state(other)).toContainText('changed on another tab or device');
  expect(profileRow(user.email)).toBe(afterFirst); // nothing overwritten

  // PR #89 review: the saved version is shown before anything can replace it.
  await expect(other.getByTestId(T.saveAgain)).toHaveCount(0);
  await other.getByTestId(T.reviewSaved).click();
  await expect(log(other)).toContainText('Edit from the first tab');
  await expect(log(other)).not.toContainText('Edit from the second tab');
  await expect(state(other)).toContainText('Your own changes are kept separately');
  await other.getByTestId(T.saveAgain).click(); // "Use my version instead"
  await expectSaved(other);
  await returnTo(page);
  await expect(log(page)).toContainText('Edit from the second tab');
  await expect(log(page)).not.toContainText('Edit from the first tab');
});

/** Two tabs; the second's edit is refused because the first saved first. Ends under review. */
async function reviewing(page: Page, context: BrowserContext, label: string) {
  const user = await signedIn(page, label);
  await startDemo(page);
  const other = await secondTab(context);
  const writes = countWrites(other);
  const release = await holdNextWrite(other, 'PUT');
  await say(other, 'Edit from the second tab');
  await say(page, 'Edit from the first tab');
  await expectSaved(page);
  release();
  await expect(state(other)).toHaveAttribute('data-state', 'conflict');
  await other.getByTestId(T.reviewSaved).click();
  await expect(log(other)).toContainText('Edit from the first tab');
  return { user, other, writes };
}

test('a newer save before "Use my version instead" is confirmed asks for a new review', async ({
  page,
  context,
}) => {
  const { user, other, writes } = await reviewing(page, context, 'persist-conflict-again');
  // The first tab saves again while the second is still showing the older saved version.
  await say(page, 'A second edit from the first tab');
  await expectSaved(page);
  const newest = profileRow(user.email);

  await other.getByTestId(T.saveAgain).click(); // "Use my version instead"
  await expect(state(other)).toHaveAttribute('data-state', 'conflict');
  await expect(other.getByTestId(T.saveAgain)).toHaveCount(0); // a new review is required
  expect(profileRow(user.email)).toBe(newest); // the newer save was not replaced
  await other.getByTestId(T.reviewSaved).click();
  await expect(log(other)).toContainText('A second edit from the first tab');
  await other.getByTestId(T.saveAgain).click();
  await expectSaved(other);
  await expect(log(other)).toContainText('Edit from the second tab');
  expect(writes).toEqual(['PUT', 'PUT', 'PUT']); // each one chosen; nothing resent automatically
});

test('a reset elsewhere before "Use my version instead" is confirmed asks for a new review', async ({
  page,
  context,
}) => {
  const { other, writes } = await reviewing(page, context, 'persist-conflict-reset');
  await page.getByTestId(T.clearEverything).click();
  await page.getByTestId(T.startFreshConfirm).click();
  await expect(page.getByTestId(T.fictionalConsent)).toBeVisible();

  await other.getByTestId(T.saveAgain).click();
  await expect(state(other)).toHaveAttribute('data-state', 'conflict');
  await expect(state(other)).toContainText('reset on another tab or device');
  await expect(other.getByTestId(T.saveAgain)).toHaveCount(0);
  expect(writes).toEqual(['PUT', 'PUT']);
});

test('an edit made during a focus re-read shows as unsaved at once and is never replaced', async ({
  page,
  context,
}) => {
  const user = await signedIn(page, 'persist-refresh-race');
  await startDemo(page);
  const other = await secondTab(context);
  const writes = countWrites(other);
  await say(page, 'Saved from the first tab');
  await expectSaved(page);
  const theirs = profileRow(user.email);

  // The second tab's re-read on return is held while the person types there.
  const release = await holdNextWrite(other, 'GET');
  await returnTo(other);
  await say(other, 'Typed during the re-read');
  await expect(state(other)).toHaveAttribute('data-state', 'unsaved'); // shown at once
  expect(writes).toEqual([]);

  release();
  // Saved against the base this tab held, so the newer save becomes a conflict.
  await expect(state(other)).toHaveAttribute('data-state', 'conflict');
  await expect(log(other)).toContainText('Typed during the re-read'); // not replaced
  expect(profileRow(user.email)).toBe(theirs);
  expect(writes).toEqual(['PUT']);
});

test('concurrent edits: keeping the saved version drops this tab’s edits only', async ({
  page,
  context,
}) => {
  await signedIn(page, 'persist-conflict-saved');
  await startDemo(page);
  const other = await secondTab(context);
  const writes = countWrites(other);
  const release = await holdNextWrite(other, 'PUT');
  await say(other, 'Edit from the second tab');
  await say(page, 'Edit from the first tab');
  await expectSaved(page);
  release();
  await expect(state(other)).toHaveAttribute('data-state', 'conflict');

  await other.getByTestId(T.reviewSaved).click();
  await other.getByTestId(T.keepSaved).click(); // "Keep this saved version"
  await expectSaved(other);
  await expect(log(other)).toContainText('Edit from the first tab');
  await expect(log(other)).not.toContainText('Edit from the second tab');
  expect(writes).toEqual(['PUT']); // the one refused save; nothing else was sent
});

test('a lost response after a commit: unknown, never resent; a re-read confirms the saved state', async ({
  page,
}) => {
  const user = await signedIn(page, 'persist-lost-after');
  await startDemo(page);
  const writes = countWrites(page);
  let lost = false;
  await page.route('**/api/profile', async (route) => {
    if (lost || route.request().method() !== 'PUT') return route.continue();
    lost = true;
    await route.fetch(); // reaches the server and commits
    await route.abort('connectionreset'); // the answer never arrives
  });
  await say(page, 'Saved, but the answer is lost');
  await expect(state(page)).toHaveAttribute('data-state', 'unknown:waiting');
  await expect(state(page)).toContainText('can’t tell whether your last change was saved');
  const [, revision] = profileRow(user.email).split(' ');

  await page.getByTestId(T.checkSaved).click();
  await expect(state(page)).toHaveAttribute('data-state', 'saved');
  await expect(state(page)).toContainText('Your changes are in your saved profile.');
  expect(writes).toEqual(['PUT']);
  expect(profileRow(user.email).split(' ')[1]).toBe(revision);
});

test('a save lost before the server: undetermined until the person saves again, once', async ({
  page,
}) => {
  const user = await signedIn(page, 'persist-lost-before');
  await startDemo(page);
  const before = profileRow(user.email).split(' ')[1];
  const writes = countWrites(page);
  let lost = false;
  await page.route('**/api/profile', async (route) => {
    if (lost || route.request().method() !== 'PUT') return route.continue();
    lost = true;
    await route.abort('connectionreset'); // never reaches the server
  });
  await say(page, 'This one never arrives');
  await expect(state(page)).toHaveAttribute('data-state', 'unknown:waiting');
  await page.getByTestId(T.checkSaved).click();
  await expect(state(page)).toHaveAttribute('data-state', 'unknown:undetermined');
  expect(writes).toEqual(['PUT']);
  await expect(log(page)).toContainText('This one never arrives'); // still on the page

  await page.getByTestId(T.saveAgain).click();
  await expectSaved(page);
  expect(writes).toEqual(['PUT', 'PUT']);
  expect(Number(profileRow(user.email).split(' ')[1])).toBe(Number(before) + 1);
});

test('a confirmed rollback keeps the changes and saves only when asked', async ({ page }) => {
  const user = await signedIn(page, 'persist-rollback');
  await startDemo(page);
  const before = profileRow(user.email);
  const writes = countWrites(page);
  const released = await holdLock(
    `select 1 from public.financial_profiles p join auth.users u on u.id = p.user_id where u.email = '${user.email}' for update`,
    4,
  );
  await say(page, 'Blocked by a held row');
  await expect(state(page)).toHaveAttribute('data-state', 'failed', { timeout: 15000 });
  await expect(state(page)).toContainText('nothing was changed');
  expect(profileRow(user.email)).toBe(before);
  await released();

  await say(page, 'And one more');
  expect(writes).toEqual(['PUT']); // no automatic retry, even after a new edit
  await page.getByTestId(T.saveAgain).click();
  await expectSaved(page);
  await page.reload();
  await expect(log(page)).toContainText('And one more');
});

test('a session ended elsewhere stops saving and keeps the changes on the page', async ({
  page,
  context,
}) => {
  await signedIn(page, 'persist-session-ended');
  await startDemo(page);
  sql(`delete from auth.sessions where id = '${await storedSessionId(context)}';`);
  await say(page, 'Typed after the session ended');
  await expect(state(page)).toHaveAttribute('data-state', 'signed_out');
  await expect(state(page)).toContainText('Your session has ended');
  await expect(state(page).getByRole('link', { name: 'Sign in again' })).toHaveAttribute(
    'href',
    '/login',
  );
  await expect(log(page)).toContainText('Typed after the session ended');
});

test('start fresh resets the saved profile, and a stale tab cannot restore it', async ({
  page,
  context,
}) => {
  const user = await signedIn(page, 'persist-reset');
  await startDemo(page);
  await say(page, 'Before starting fresh');
  await expectSaved(page);
  const other = await secondTab(context);
  const release = await holdNextWrite(other, 'PUT');
  await say(other, 'A stale edit');

  await page.getByTestId(T.clearEverything).click();
  await page.getByTestId(T.startFreshConfirm).click();
  await expect(
    page.getByText('Your plan was cleared and your saved profile started fresh.'),
  ).toBeVisible();
  await expect(page.getByTestId(T.fictionalConsent)).toBeVisible();
  await expectSaved(page);
  const afterReset = profileRow(user.email);

  // The stale tab's save was based on the old generation: refused, nothing restored.
  release();
  await expect(state(other)).toHaveAttribute('data-state', 'conflict');
  await expect(state(other)).toContainText('reset on another tab or device');
  expect(profileRow(user.email)).toBe(afterReset);
  await other.getByTestId(T.reviewSaved).click(); // "Show the reset plan"
  await expect(other.getByTestId(T.fictionalConsent)).toBeVisible();
  await other.getByTestId(T.keepSaved).click(); // "Keep the reset plan"
  await expectSaved(other);

  await page.reload();
  await expect(page.getByTestId(T.fictionalConsent)).toBeVisible();
  await expect(page.getByText('Before starting fresh')).toHaveCount(0);
});

test('a reset whose answer is lost is never repeated; a re-read shows it happened', async ({
  page,
}) => {
  await signedIn(page, 'persist-reset-lost');
  await startDemo(page);
  const writes = countWrites(page);
  await page.route('**/api/profile', async (route) => {
    if (route.request().method() !== 'DELETE') return route.continue();
    await route.fetch();
    await route.abort('connectionreset');
  });
  await page.getByTestId(T.clearEverything).click();
  await page.getByTestId(T.startFreshConfirm).click();
  await expect(state(page)).toHaveAttribute('data-state', 'reset_unknown:waiting');
  await page.getByTestId(T.checkSaved).click();
  await expect(page.getByText('Your saved profile was reset.')).toBeVisible();
  await expect(page.getByTestId(T.fictionalConsent)).toBeVisible();
  expect(writes).toEqual(['DELETE']);
});

test('start fresh without a recent sign-in asks to sign in again and changes nothing', async ({
  page,
}) => {
  const user = await signedIn(page, 'persist-reauth');
  await startDemo(page);
  const before = profileRow(user.email);
  // The server's answer for a sign-in older than ten minutes (route.ts, D7).
  await page.route('**/api/profile', (route) =>
    route.request().method() === 'DELETE'
      ? route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({
            error: 'Confirm your password to start fresh. Nothing was changed.',
            code: 'reauthenticate',
            outcome: 'not_committed',
          }),
        })
      : route.continue(),
  );
  await page.getByTestId(T.clearEverything).click();
  await page.getByTestId(T.startFreshConfirm).click();
  await expect(state(page)).toHaveAttribute('data-state', 'reauthenticate');
  await expect(state(page).getByRole('link', { name: 'Sign in again' })).toHaveAttribute(
    'href',
    '/login?error=reauthenticate',
  );
  await expect(page.getByTestId(T.chatInput)).toBeAttached();
  expect(profileRow(user.email)).toBe(before);
});
