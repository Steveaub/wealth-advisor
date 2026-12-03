import { expect, test, type Page } from '@playwright/test';
import { TEST_IDS as T } from '../src/lib/testids';

/**
 * PR #64, in the browser: necessities of $2,000, all of it rent that ends at purchase, and a $0
 * housing cost after buying are valid entries. The home comparison cannot be calculated from
 * them, so it says so; the advisor keeps working and nothing is invented or changed.
 */
async function show(page: Page, name: 'Chat' | 'Picture' | 'Plan') {
  const tab = page.getByRole('tab', { name, exact: true });
  if (await tab.isVisible()) await tab.click();
}

test('a $0 owner cost leaving $0 necessities never breaks the advisor', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByTestId(T.loadDemoHousehold).click();

  await show(page, 'Chat');
  await page.getByText('Enter quick numbers instead').click();
  await page
    .locator(`[data-testid="${T.quickNumbersField}"][data-field="essentialSpending"]`)
    .fill('2000');
  await page.getByTestId(T.quickNumbersSave).last().click();

  await show(page, 'Picture');
  await page.getByRole('button', { name: 'Edit goal details' }).click();
  await page.locator('input[name="current"]').fill('2000');
  await page.locator('input[name="owner"]').fill('0');
  await page.getByRole('button', { name: 'Save goal' }).click();

  // Picture still shows today's figures from the confirmed numbers.
  await expect(page.getByTestId(T.todaySpending).first()).toBeVisible();
  await expect(page.getByTestId(T.safetyRunway).first()).toBeVisible();

  // Plan explains why the home options can't be calculated; nothing can be chosen.
  await show(page, 'Plan');
  await page.getByTestId(T.compareOpen).click();
  await expect(page.locator('#pane-plan')).toContainText(
    'The home options can’t be calculated with these housing costs',
  );
  await expect(page.getByTestId(T.scenarioChoose)).toHaveCount(0);
  await expect(page.locator('#pane-plan')).not.toContainText(/Month \d/);

  // Chat still works, and the confirmed values were kept as entered.
  await show(page, 'Picture');
  await page.getByRole('button', { name: 'Edit goal details' }).click();
  await expect(page.locator('input[name="owner"]')).toHaveValue('0');
  await expect(page.locator('input[name="current"]')).toHaveValue('2000');
  await show(page, 'Chat');
  await expect(page.getByTestId(T.chatInput)).toBeEnabled();
  expect(errors).toEqual([]);
});
