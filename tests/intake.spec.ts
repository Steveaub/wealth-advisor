import { expect, test, type Page } from '@playwright/test';
import { localDiscovery } from '../src/lib/intake/discovery';
import { founderIntake } from './fixtures/founder-intake';
import { requestSchema } from '../src/lib/intake/contracts';
async function send(page: Page, text: string) {
  await page.getByLabel('Your fictional message').fill(text);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
}
async function consent(page: Page, google = false) {
  await page.getByRole('checkbox', { name: /I will use fictional/ }).check();
  if (google) await page.getByRole('checkbox', { name: /I understand Google/ }).check();
}
test('five-minute household, income, home and retirement conversation with review and corrections (mocked Gemini)', async ({
  page,
}) => {
  await page.route('**/api/intake', async (route) => {
    const input = requestSchema.parse(route.request().postDataJSON());
    const result = localDiscovery(input);
    await route.fulfill({
      json: {
        ...result,
        mode: 'gemini',
        notice: 'Mocked Gemini response for browser validation; no provider request.',
      },
    });
  });
  await page.goto('/intake');
  await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeDisabled();
  await consent(page, true);
  await send(
    page,
    'I am married with 2 kids. I take home $8500 a month. I want to buy a home and retire.',
  );
  await expect(page.getByRole('button', { name: 'Confirm goal Home purchase' })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Confirm goal Retirement', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('log')).toContainText('monthly lifestyle spending');
  await expect(page.getByTestId('monthly-income')).toHaveText('Not confirmed');
  for (const label of ['Household', 'People relying on your income', 'Monthly take-home income'])
    await page.getByRole('button', { name: `Confirm ${label}`, exact: true }).click();
  await page.getByRole('button', { name: 'Confirm goal Home purchase' }).click();
  await page.getByRole('button', { name: 'Confirm goal Retirement', exact: true }).click();
  await expect(page.getByTestId('monthly-income')).toHaveText('$8,500');
  await send(page, 'What are emergency savings?');
  await expect(page.getByRole('log')).toContainText('cash for unexpected costs');
  await send(page, 'Actually my monthly income is $9000.');
  await expect(page.getByText('Correction proposed.')).toBeVisible();
  await expect(page.getByTestId('monthly-income')).toHaveText('$8,500');
  await page.getByRole('button', { name: 'Confirm Monthly take-home income', exact: true }).click();
  await expect(page.getByTestId('monthly-income')).toHaveText('$9,000');
  await send(page, 'My retirement spending is $6000 per month.');
  await page
    .getByRole('button', { name: 'Confirm Retirement lifestyle per month', exact: true })
    .click();
  await send(
    page,
    'Essentials $4000 a month, other must-pay bills $500 a month and meals out $1000 a month. Emergency savings $30000 and investments $416666.67.',
  );
  for (const label of [
    'Monthly necessities',
    'Other monthly must-pay bills',
    'Monthly meals out and fun',
    'Emergency cash',
    'Usable investments',
  ])
    await page.getByRole('button', { name: `Confirm ${label}`, exact: true }).click();
  await expect(page.getByText('6.0 months of backup', { exact: true })).toBeVisible();
  await expect(page.getByText('2.8 lifestyle months / year', { exact: true })).toBeVisible();
  await expect(page.getByText('Preliminary: confirmed fictional emergency cash')).toBeVisible();
  await page.getByText('Your structured profile', { exact: true }).click();
  await expect(page.getByText('Confirmed goal: Retirement')).toContainText(
    'no lump-sum assumption',
  );
  await expect(page.getByText('Debt balance').first()).toContainText('Missing');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Clear conversation and profile' }).click();
  await expect(page.getByTestId('monthly-income')).toHaveText('Not confirmed');
  await expect(page.getByRole('checkbox', { name: /I understand Google/ })).not.toBeChecked();
});
test('local fallback works without a key and supports estimated notes without hidden confirmation', async ({
  page,
}) => {
  await page.goto('/intake');
  await consent(page);
  await send(page, 'My emergency savings are around $30000.');
  await expect(page.getByRole('log')).toContainText('Local fallback');
  await expect(
    page.getByRole('button', { name: 'Confirm Emergency cash', exact: true }),
  ).toBeVisible();
  await expect(page.getByText('6.0 months of backup', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Discard Emergency cash', exact: true }).click();
  await page.reload();
  await expect(page.getByTestId('monthly-income')).toHaveText('Not confirmed');
});
test('clearing and withdrawing provider consent prevent late responses from restoring notes', async ({
  page,
}) => {
  let release: () => void = () => {};
  await page.route('**/api/intake', async (route) => {
    const input = requestSchema.parse(route.request().postDataJSON());
    await new Promise<void>((r) => {
      release = r;
    });
    try {
      await route.fulfill({ json: { ...localDiscovery(input), mode: 'gemini' } });
    } catch {
      /* canceled request */
    }
  });
  await page.goto('/intake');
  await consent(page, true);
  await send(page, 'I take home $8500 a month.');
  await expect(page.getByRole('button', { name: 'Cancel response' })).toBeVisible();
  await page.getByRole('checkbox', { name: /I understand Google/ }).uncheck();
  release();
  await expect(page.getByRole('button', { name: 'Confirm Monthly take-home income' })).toHaveCount(
    0,
  );
  await expect(page.getByTestId('monthly-income')).toHaveText('Not confirmed');
  await page.getByRole('button', { name: 'Clear conversation and profile' }).click();
  await expect(page.getByRole('log')).not.toContainText('I take home');
});
test('HTTP rate limits preserve the profile and allow retry', async ({ page }) => {
  await page.route('**/api/intake', (route) =>
    route.fulfill({ status: 429, json: { error: 'busy' } }),
  );
  await page.goto('/intake');
  await consent(page, true);
  await send(page, 'Hello');
  await expect(page.getByRole('alert').filter({ hasText: 'wait a minute' })).toContainText(
    'wait a minute',
  );
  await expect(page.getByTestId('monthly-income')).toHaveText('Not confirmed');
  await page.getByLabel('Your fictional message').fill('Try again');
  await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeEnabled();
});

test('founder current-finances interruption answers before returning to retirement', async ({
  page,
}) => {
  await page.route('**/api/intake', async (route) => {
    const input = requestSchema.parse(route.request().postDataJSON());
    await route.fulfill({ json: localDiscovery(input) });
  });
  await page.goto('/intake');
  await consent(page);
  await send(
    page,
    'I take home $8500 monthly. Essentials $4000, other must-pay bills $500, meals out $1000, emergency savings $30000, investments $100000 and debt balance $8000. I want to retire.',
  );
  await expect(page.getByRole('log')).toContainText('What monthly lifestyle spending');
  for (const label of [
    'Monthly take-home income',
    'Monthly necessities',
    'Other monthly must-pay bills',
    'Monthly meals out and fun',
    'Emergency cash',
    'Usable investments',
    'Debt balance',
  ])
    await page.getByRole('button', { name: `Confirm ${label}`, exact: true }).click();
  await send(
    page,
    "Before we talk about retirement, can we focus on my current financial situation? I just told you about my income, expenses, savings, investments, and credit card debt. Based on that information, what can you tell me about how we're managing our money? What concerns you, and what additional information would you need before making recommendations?",
  );
  const log = page.getByRole('log');
  await expect(log).toContainText('6.0 months');
  await expect(log).toContainText('repayment obligations');
  await expect(log).toContainText('What interest rates apply to your credit cards?');
  await expect(log.locator('p').last()).not.toContainText('What monthly lifestyle spending');
  await send(page, founderIntake.followup);
  await expect(log.locator('p').last()).toContainText('24%');
  await expect(log.locator('p').last()).toContainText('$350.00');
  await expect(log.locator('p').last()).toContainText('not added to your bills again');
  await expect(log.locator('p').last()).toContainText('down payment');
  await expect(log.locator('p').last()).not.toContainText('Let’s look at today first');
  await expect(log.locator('p').last()).not.toContainText('What interest rates');
  for (const label of [
    'Debt interest rate',
    'Monthly debt payment (detail only)',
    'Debt payment within other bills',
  ])
    await expect(page.getByRole('button', { name: `Confirm ${label}`, exact: true })).toBeVisible();
  await send(page, 'Let’s return to retirement.');
  await expect(log.locator('p').last()).toContainText('What monthly lifestyle spending');
});
