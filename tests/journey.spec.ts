import { expect, test, type Page } from '@playwright/test';

async function navigate(page: Page, name: string) {
  await page
    .getByRole('navigation', { name: 'Main navigation' })
    .getByRole('button', { name, exact: true })
    .click();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
});

test('reviewed hypothetical spending changes freedom while cash runway stays separate', async ({
  page,
}) => {
  await page.getByRole('combobox', { name: 'Demo persona' }).selectOption('commission');
  await expect(page.getByTestId('funded-months')).toHaveText('2.0');
  await expect(page.getByTestId('runway')).toContainText('6.0');
  await navigate(page, 'Discover');
  await page
    .getByRole('spinbutton', { name: 'Desired annual lifestyle ($)', exact: true })
    .fill('50000');
  await page.getByRole('button', { name: 'Save hypothetical profile' }).click();
  await expect(page.getByRole('status')).toContainText('Hypothetical profile saved');
  await navigate(page, 'Your Freedom');
  await expect(page.getByTestId('funded-months')).toHaveText('4.0');
  await expect(page.getByTestId('runway')).toContainText('6.0');
  await navigate(page, 'Your Pyramid');
  await expect(page.getByLabel('Financial pyramid')).toContainText('Designated emergency cash');
  await expect(page.getByLabel('Financial pyramid')).toContainText('$30,000');
  await expect(page.getByLabel('Financial pyramid')).toContainText('emergency cash excluded');
  await expect(
    page.getByText('Monthly emergency budget', { exact: true }).locator('..'),
  ).toContainText('$5,000');
});

test('all scenario choices remain proposals and completed action survives session refresh', async ({
  page,
}) => {
  await navigate(page, 'Your Plan');
  for (const title of ['Build your buffer', 'Balance both goals', 'Prioritize investing']) {
    const card = page
      .locator('section.scenario')
      .filter({ has: page.getByRole('heading', { name: title, exact: true }) });
    await card.getByRole('button', { name: 'Choose this plan' }).click();
    await expect(card.getByRole('button', { name: 'Selected', exact: true })).toBeVisible();
    await expect(page.getByTestId('action-status')).toHaveText('Selected — not executed');
  }
  await page.getByRole('button', { name: 'Mark action complete' }).click();
  await expect(page.getByTestId('action-status')).toHaveText('Completed by you');
  await page.reload();
  await navigate(page, 'Your Plan');
  await expect(page.getByTestId('action-status')).toHaveText('Completed by you');
  await expect(page.getByRole('button', { name: 'Mark action complete' })).toBeDisabled();
  await page.getByRole('button', { name: 'Delete action', exact: true }).click();
  await expect(page.getByTestId('action-status')).toHaveCount(0);
});

test('conversation requires consent and accepts, corrects and deletes source-labeled notes', async ({
  page,
}) => {
  await navigate(page, 'Discover');
  const send = page.getByRole('button', { name: 'Explore this thought' });
  await expect(send).toBeDisabled();
  await page
    .getByRole('textbox', { name: 'What would you like your money to make possible?' })
    .fill('I dined out more after a promotion');
  await page.getByRole('checkbox', { name: /fictional details and consent/ }).check();
  await send.click();
  await expect(
    page.getByText('DETERMINISTIC DEMO · NOT AN AI MODEL', { exact: true }),
  ).toBeVisible();
  await expect(page.locator('.claim blockquote')).toHaveText('I dined out more after a promotion');
  await expect(
    page.getByText('Source: user self-report · Confidence: self-report, not verified'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Accept note', exact: true }).click();
  await expect(page.locator('.claim.accepted')).toHaveCount(1);
  await page.getByRole('button', { name: 'Correct note', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'What would you like your money to make possible?' })
    .fill('I no longer spend more after my raise');
  await send.click();
  // Existing evidence stays until the proposed replacement is explicitly accepted.
  await expect(page.locator('.claim.accepted blockquote')).toHaveText(
    'I dined out more after a promotion',
  );
  await page.getByRole('button', { name: 'Accept note', exact: true }).click();
  await expect(page.locator('.claim.accepted')).toHaveCount(1);
  await expect(page.locator('.claim.accepted blockquote')).toHaveText(
    'I no longer spend more after my raise',
  );
  await page.getByRole('button', { name: 'Delete note', exact: true }).click();
  await expect(page.locator('.claim.accepted')).toHaveCount(0);
  await page.getByRole('button', { name: 'Clear conversation and notes' }).click();
  await expect(send).toBeDisabled();
  await expect(
    page.getByRole('textbox', { name: 'What would you like your money to make possible?' }),
  ).toBeEmpty();
});

test('fictional account review excludes unclassified and revoked data without adding holdings twice', async ({
  page,
}) => {
  await navigate(page, 'Connections');
  await expect(page.getByRole('button', { name: 'Load fictional accounts' })).toBeDisabled();
  await page.getByRole('checkbox', { name: /Preview fictional account data/ }).check();
  await page.getByRole('button', { name: 'Load fictional accounts' }).click();
  const totals = page.getByText('Reviewed eligible investments', { exact: true }).locator('..');
  await expect(totals).toContainText('$416,667');
  const apply = page.getByRole('button', { name: 'Apply reviewed fictional balances' });
  await expect(apply).toBeDisabled();
  await page
    .getByRole('combobox', { name: 'Classification for Fictional brokerage', exact: true })
    .selectOption('unreviewed');
  await expect(totals).toContainText('$0');
  await page.getByRole('checkbox', { name: /I reviewed included balances/ }).check();
  await expect(apply).toBeDisabled();
  await page
    .getByRole('combobox', { name: 'Classification for Fictional brokerage', exact: true })
    .selectOption('investment');
  await page.getByRole('checkbox', { name: /I reviewed included balances/ }).check();
  await expect(apply).toBeEnabled();
  await apply.click();
  await navigate(page, 'Your Freedom');
  // The holding equals the account value; counting both would incorrectly display 4.0.
  await expect(page.getByTestId('funded-months')).toHaveText('2.0');
  await navigate(page, 'Connections');
  await page.getByRole('checkbox', { name: /Preview fictional account data/ }).check();
  await page.getByRole('button', { name: 'Load fictional accounts' }).click();
  await page.getByRole('button', { name: 'Disconnect fictional snaptrade', exact: true }).click();
  await expect(
    page.getByText('Reviewed eligible investments', { exact: true }).locator('..'),
  ).toContainText('$0');
  await expect(page.getByText(/Excluded · Disconnected or unauthorized/)).toBeVisible();
  await page.getByRole('button', { name: 'Disconnect and delete fictional import' }).click();
  await expect(page.locator('.account-row')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Load fictional accounts' })).toBeDisabled();
});

test('simulated check-in needs consent and never labels one lower paycheck distress', async ({
  page,
}) => {
  await navigate(page, 'Your Plan');
  const simulate = page.getByRole('button', { name: 'Simulate one lower paycheck' });
  await expect(simulate).toBeDisabled();
  const consent = page.getByRole('checkbox', { name: 'Show a simulated income check-in' });
  await consent.check();
  await simulate.click();
  await expect(page.getByRole('status')).toContainText(
    'one lower paycheck is not evidence of distress',
  );
  await consent.uncheck();
  await expect(simulate).toBeDisabled();
  await expect(page.getByText(/Demo check-in:/)).toHaveCount(0);
});

test('empty and zero positive inputs retain last valid financial model without crashing', async ({
  page,
}) => {
  await navigate(page, 'Discover');
  const desired = page.getByRole('spinbutton', {
    name: 'Desired annual lifestyle ($)',
    exact: true,
  });
  await desired.fill('');
  await page.getByRole('button', { name: 'Save hypothetical profile' }).click();
  expect(await desired.evaluate((element: HTMLInputElement) => element.validity.valueMissing)).toBe(
    true,
  );
  await desired.fill('0');
  await page.getByRole('button', { name: 'Save hypothetical profile' }).click();
  await expect(page.locator('main p[role=alert]')).toContainText('Spending must be positive');
  await navigate(page, 'Your Freedom');
  await expect(page.getByTestId('funded-months')).toHaveText('2.0');
});

test('oversized projections report supported-range limits while retaining a usable model', async ({
  page,
}) => {
  await navigate(page, 'Discover');
  await page
    .getByRole('spinbutton', { name: 'Desired annual lifestyle ($)', exact: true })
    .fill('1000000000000');
  await page.getByRole('button', { name: 'Save hypothetical profile' }).click();
  await expect(page.getByRole('status')).toContainText('Hypothetical profile saved');
  await navigate(page, 'Your Freedom');
  await page.getByRole('button', { name: '10-year spending scenario', exact: true }).click();
  await page.getByRole('spinbutton', { name: 'Annual inflation (%)', exact: true }).fill('20');
  await page
    .getByRole('spinbutton', { name: 'Annual lifestyle growth (%)', exact: true })
    .fill('20');
  await expect(page.locator('main p[role=alert]')).toContainText(
    'projection exceeds the supported numeric range',
  );
  await expect(page.getByTestId('funded-months')).toHaveText('0.0');
  await page.getByRole('button', { name: 'Reset demo' }).click();
  await expect(page.getByTestId('funded-months')).toHaveText('2.0');
});

test('critical views fit the viewport and remain keyboard navigable', async ({ page }) => {
  for (const view of ['Your Freedom', 'Discover', 'Your Pyramid', 'Your Plan', 'Connections']) {
    await navigate(page, view);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    ).toBe(true);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  }
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
});

test('clearing an in-flight conversation prevents late notes from reappearing', async ({
  page,
}) => {
  await navigate(page, 'Discover');
  let release: () => void = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/conversation', async (route) => {
    await pending;
    try {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          mode: 'demo',
          reply: 'late response',
          claims: [
            {
              id: 'claim-late',
              field: 'goal',
              value: 'Late note',
              source: 'user_self_report',
              sourceQuote: 'I want to retire',
              confidence: 'self_report',
              status: 'proposed',
            },
          ],
          notice: 'demo',
        }),
      });
    } catch {
      /* Browser canceled the request. */
    }
  });
  await page.getByRole('checkbox', { name: /fictional details and consent/ }).check();
  const sent = page.waitForRequest('**/api/conversation');
  await page.getByRole('button', { name: 'Explore this thought' }).click();
  await sent;
  await page.getByRole('button', { name: 'Clear conversation and notes' }).click();
  release();
  await expect(
    page.getByRole('textbox', { name: 'What would you like your money to make possible?' }),
  ).toBeEmpty();
  await expect(page.locator('.claim')).toHaveCount(0);
  await expect(page.getByText('late response', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Explore this thought' })).toBeDisabled();
});

test('demo data notice explains storage, model sharing and launch limits', async ({ page }) => {
  await page.getByRole('link', { name: 'Demo data & limitations' }).click();
  await expect(page.getByRole('heading', { name: 'A clear picture of this demo.' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'What a conversation sends' })).toBeVisible();
  await expect(page.getByText(/Only topic labels/)).toBeVisible();
  await expect(page.getByText(/No bank or brokerage is connected/)).toBeVisible();
  await page.getByRole('link', { name: 'Back to the fictional demo', exact: false }).click();
  await expect(page.getByTestId('funded-months')).toHaveText('2.0');
});
