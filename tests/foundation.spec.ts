import { test, expect } from '@playwright/test';
test('application responds with a fictional demo and secure headers', async ({ page }) => {
  const response = await page.goto('/');
  expect(response?.status()).toBe(200);
  expect(response?.headers()['x-frame-options']).toBe('DENY');
  await expect(
    page.getByRole('heading', { name: 'What would you like your money to help you accomplish?' }),
  ).toBeVisible();
  await expect(page.getByText('I’ll use fictional details only.')).toBeVisible();
});
