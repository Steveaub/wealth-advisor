import { test, expect } from '@playwright/test';
test('application responds with a fictional demo and secure headers', async ({ page }) => {
  const response = await page.goto('/');
  expect(response?.status()).toBe(200);
  expect(response?.headers()['x-frame-options']).toBe('DENY');
  await expect(
    page.getByRole('heading', { name: 'Your money, measured in freedom.' }),
  ).toBeVisible();
  await expect(page.getByText('Fictional demo profile', { exact: false })).toBeVisible();
});
