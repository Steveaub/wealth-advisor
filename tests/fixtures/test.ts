import { test as base, expect, type Page } from '@playwright/test';
import { createConfirmedUser, signInThroughUi } from './auth';

export * from '@playwright/test';

/** The shared state written by auth.setup.ts (SIGNED_IN_STATE in playwright.config.ts). */
const SIGNED_IN_STATE = 'tests/.auth/user.json';

/**
 * Since S3.3 a signed-in plan is saved to the account, so tests sharing one user would share (and
 * race on) one saved plan. Every test that would use the shared signed-in state instead gets its
 * own fictional user, signed in through the real login page. Tests that set their own state with
 * `test.use({ storageState })` are unchanged.
 */
export const test = base.extend({
  storageState: async ({ storageState, browser, baseURL }, provide) => {
    if (storageState !== SIGNED_IN_STATE) return provide(storageState);
    const { email, password } = await createConfirmedUser('journey');
    const context = await browser.newContext({ baseURL });
    const page = await context.newPage();
    await signInThroughUi(page, email, password);
    const state = await context.storageState();
    await context.close();
    await provide(state);
  },
});

/** Waits until every change on the page is saved to the account. */
export async function expectSaved(page: Page) {
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-state', 'saved');
}
