import { expect, test } from '@playwright/test';
import { TEST_IDS as T } from '../src/lib/testids';

/** Checks carried over from the original root-shell journey, applied to the advisor shell. */
test('every pane fits the viewport and the shell is keyboard reachable', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByTestId(T.loadDemoHousehold).click();
  for (const name of ['Chat', 'Picture', 'Plan']) {
    const tab = page.getByRole('tab', { name, exact: true });
    if (await tab.isVisible()) await tab.click();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    ).toBe(true);
  }
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
});

test('starting needs the fictional-data box, and the data notice is one link away', async ({
  page,
}) => {
  await page.goto('/');
  await expect(page.getByTestId(T.startWithGoal)).toBeDisabled();
  await page.goto('/privacy');
  await expect(page.getByRole('heading', { name: 'A clear picture of this demo.' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Use fictional details only' })).toBeVisible();
  await expect(page.getByText(/No bank or brokerage is connected/)).toBeVisible();
  await page.getByRole('link', { name: 'Back to the fictional demo', exact: false }).click();
  await expect(
    page.getByRole('heading', { name: 'What would you like your money to help you accomplish?' }),
  ).toBeVisible();
});
