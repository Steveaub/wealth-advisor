import { expect, test } from '@playwright/test';
test('guided answers require confirmation, remain correctable and finish', async ({ page }) => {
  await page.goto('/prototype');
  await expect(page.getByRole('heading', { name: 'Your money.' })).toBeVisible();
  await page.getByLabel('Hypothetical amount in USD').fill('9000');
  await page.getByRole('button', { name: 'Review answer' }).click();
  await expect(page.locator('[class*=income]')).toContainText('$8,500');
  await page.getByRole('button', { name: 'Confirm hypothetical answer' }).click();
  await expect(page.locator('[class*=income]')).toContainText('$9,000');
  for (const amount of ['4500', '1000', '30000', '416666.67', '50000', '9', '2000']) {
    await page.locator('#answer').fill(amount);
    await page.getByRole('button', { name: 'Review answer' }).click();
    await page.getByRole('button', { name: 'Confirm hypothetical answer' }).click();
  }
  await expect(page.getByText('4.0 lifestyle months / year', { exact: true })).toBeVisible();
  await expect(page.getByText('Your answers · 8/8 confirmed')).toBeVisible();
  await page.getByText('Your answers · 8/8 confirmed').click();
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
  await page.locator('#answer').fill('');
  await page.getByRole('button', { name: 'Review answer' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Check your answer' })).toBeVisible();
  await expect(page.locator('[class*=income]')).toContainText('$9,000');
  await page.getByRole('button', { name: 'Start over' }).click();
  await expect(page.getByText('Your answers · 0/8 confirmed')).toBeVisible();
});
test('pyramid supports focus, hover, tap and hypothetical target changes without overflow', async ({
  page,
  isMobile,
}) => {
  await page.goto('/prototype');
  const safety = page.getByRole('button', { name: /02 Safety/ });
  await safety.focus();
  await expect(page.locator('#layer-detail')).toContainText('Cash for a difficult stretch');
  if (!isMobile) await page.getByRole('button', { name: /03 Work Optional/ }).hover();
  await page.getByRole('button', { name: /03 Work Optional/ }).click();
  await expect(page.locator('#layer-detail')).toContainText('not guaranteed');
  await page.getByLabel('What if my emergency savings reached the goal?').check();
  await expect(page.locator('[class*=arrows]')).toContainText('Emergency savings $0');
  await expect(page.locator('[class*=arrows]')).toContainText('Investments $2,000');
  await expect(page.getByText('Not assigned yet:')).toContainText('$1,000');
  await page.getByLabel('What if my emergency savings reached the goal?').uncheck();
  await expect(page.locator('[class*=arrows]')).toContainText('Emergency savings $2,000');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
