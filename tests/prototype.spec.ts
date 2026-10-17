import { expect, test } from '@playwright/test';
test('guided answers require confirmation, remain correctable and finish', async ({ page }) => {
  await page.goto('/prototype');
  await page.getByRole('button', { name: 'Start with my financial basics' }).click();
  await expect(page.getByRole('heading', { name: 'Your money.' })).toBeVisible();
  await page.getByLabel('Hypothetical amount in USD').fill('9000');
  await page.getByRole('button', { name: 'Review answer' }).click();
  await expect(page.getByTestId('monthly-income')).toContainText('$8,500');
  await page.getByRole('button', { name: 'Confirm hypothetical answer' }).click();
  await expect(page.getByTestId('monthly-income')).toContainText('$9,000');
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
  await expect(page.getByTestId('monthly-income')).toContainText('$9,000');
  await page.getByRole('button', { name: 'Start over' }).click();
  await page.getByRole('button', { name: 'Start with my financial basics' }).click();
  await expect(page.getByText('Your answers · 0/8 confirmed')).toBeVisible();
});
test('pyramid supports focus, hover, tap and hypothetical target changes without overflow', async ({
  page,
  isMobile,
}) => {
  await page.goto('/prototype');
  await page.getByRole('button', { name: 'Start with my financial basics' }).click();
  const safety = page.getByRole('button', { name: /02 Safety/ });
  await safety.focus();
  await expect(page.locator('#layer-detail')).toContainText('Cash for a difficult stretch');
  if (!isMobile) await page.getByRole('button', { name: /03 Work Optional/ }).hover();
  await page.getByRole('button', { name: /03 Work Optional/ }).click();
  await expect(page.locator('#layer-detail')).toContainText('not guaranteed');
  await page.getByLabel('What if my emergency savings reached the goal?').check();
  await expect(page.locator('svg')).toContainText('To Safety$0/mo');
  await expect(page.locator('svg')).toContainText('To investments$2,000/mo');
  await expect(page.getByText('Not assigned yet:')).toContainText('$1,000');
  await page.getByLabel('What if my emergency savings reached the goal?').uncheck();
  await expect(page.locator('svg')).toContainText('To Safety$2,000/mo');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
test('custom goals stay outside the pyramid and adjustable proposals respect capacity', async ({
  page,
}) => {
  await page.goto('/prototype');
  for (const answer of ['A music studio', '6000', '1000']) {
    await page.getByLabel('Goal answer').fill(answer);
    await page
      .getByRole('button', { name: answer === '1000' ? 'Confirm fictional goal' : 'Next question' })
      .click();
  }
  await page.getByRole('button', { name: 'Continue with these goals' }).click();
  await expect(page.getByText('Making room for:')).toContainText('A music studio');
  await page.getByText('Explore a monthly plan', { exact: true }).click();
  await page.getByLabel('Explore a hypothetical split').selectOption('split');
  await page.getByText('Adjust the proposed monthly amounts').click();
  await expect(page.getByLabel('Proposed monthly A music studio')).toHaveValue('1000');
  await page.getByLabel('Proposed monthly Safety').fill('500');
  await expect(page.getByText('Not assigned yet:')).toContainText('$1,500');
  await page.getByLabel('Proposed monthly A music studio').fill('1500');
  await expect(page.getByTestId('proposed-total')).toHaveText('$2,000');
  await expect(page.getByText('Time at this proposed amount:')).toContainText('4 months');
  await page.getByLabel('Proposed monthly Work Optional').fill('100');
  await expect(page.getByRole('alert').filter({ hasText: 'Keep the total' })).toBeVisible();
  await expect(page.getByTestId('proposed-total')).toHaveText('$2,000');
  await expect(page.locator('svg [role=button]')).toHaveCount(3);
  await page.getByRole('button', { name: '02 Safety' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#layer-detail')).toContainText('$30,000');
  await page.getByText('Your answers · 0/8 confirmed').click();
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
  await page.locator('#answer').fill('1000');
  await page.getByRole('button', { name: 'Review answer' }).click();
  await page.getByRole('button', { name: 'Confirm hypothetical answer' }).click();
  await expect(page.getByTestId('proposed-total')).toHaveText('$0');
  await expect(page.getByTestId('reserve-flow')).toHaveText('$0/mo');
  await expect(page.getByText('Not assigned yet:')).toContainText(
    'Spending exceeds income by $4,500',
  );
});

test('common goals can be confirmed and removed without adding pyramid levels', async ({
  page,
}) => {
  await page.goto('/prototype');
  for (const answer of ['Travel', '2000', '0']) {
    await page.getByLabel('Goal answer').fill(answer);
    await page
      .getByRole('button', { name: answer === '0' ? 'Confirm fictional goal' : 'Next question' })
      .click();
  }
  await expect(page.getByText('Confirmed fictional goal:')).toContainText('Travel');
  await page.getByRole('button', { name: 'Remove Travel' }).click();
  await expect(page.getByText('Confirmed fictional goal:')).toHaveCount(0);
  await page.getByLabel('Goal answer').fill('Unfinished goal');
  await page.getByRole('button', { name: 'Next question' }).click();
  await page.getByRole('button', { name: 'Start over' }).click();
  await expect(page.getByLabel('Goal answer')).toHaveValue('');
  await expect(page.getByText('What would you like your money to help you do?')).toBeVisible();
  await expect(page.locator('svg [role=button]')).toHaveCount(3);
});
