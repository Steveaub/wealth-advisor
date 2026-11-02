import { expect, test, type Page } from '@playwright/test';
import { TEST_IDS as T } from '../src/lib/testids';

/** Browser reproductions from the Codex Tier 1 review of 61c078f. */
async function show(page: Page, name: 'Chat' | 'Picture' | 'Plan') {
  const tab = page.getByRole('tab', { name, exact: true });
  if (await tab.isVisible()) await tab.click();
}
const action = (page: Page, id: string) =>
  page.locator(`[data-testid="${T.planAction}"][data-action="${id}"]`);

async function demoPlanC(page: Page) {
  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByTestId(T.loadDemoHousehold).click();
  await show(page, 'Plan');
  await page.getByTestId(T.compareOpen).click();
  await page
    .locator(`[data-testid="${T.scenarioCard}"][data-scenario="C"]`)
    .getByTestId(T.scenarioChoose)
    .click();
  for (const id of ['C:cut:discretionaryTravelSpending', 'C:reserve'])
    await action(page, id).getByTestId(T.actionAccept).click();
}

test('finding 4: a rapid double submit of one contribution counts once', async ({ page }) => {
  await demoPlanC(page);
  const reserve = action(page, 'C:reserve');
  await reserve.getByTestId(T.actionReportAmount).fill('2000');
  // Two submits in the same task, before the form can re-render or clear.
  await reserve.locator('form').evaluate((form: HTMLFormElement) => {
    form.requestSubmit();
    form.requestSubmit();
  });
  await show(page, 'Picture');
  await expect(page.getByTestId(T.safetyRunway).first()).toHaveText('2.8');

  // A second, intentional contribution is a new report and is counted.
  await show(page, 'Plan');
  await reserve.getByTestId(T.actionReportAmount).fill('2000');
  await reserve.getByTestId(T.actionReport).click();
  await show(page, 'Picture');
  await expect(page.getByTestId(T.safetyRunway).first()).toHaveText('3.2');
});

test('finding 1: unconfirmed numbers are labeled preliminary on Today', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByTestId(T.startWithGoal).click();
  await show(page, 'Chat');
  await page
    .getByTestId(T.chatInput)
    .fill(
      'We take home $8,500 a month. Necessities are $4,000 including $2,200 rent, other bills are $500 for the car payment, and we spend $1,000 on meals out and fun and $700 on travel.',
    );
  await page.getByTestId(T.chatSend).click();
  // Wait for the reply: its intent moves the view, and the other tabs appear with the figures.
  await expect(page.getByTestId(T.advisorBubble)).toHaveCount(2);
  await show(page, 'Chat');
  await expect(page.getByTestId(T.reviewCard)).toBeVisible();
  // Not confirmed yet: the figures appear, but labeled preliminary.
  await show(page, 'Picture');
  await expect(page.getByTestId(T.todaySpending)).toHaveText('$6,200');
  await expect(page.getByTestId(T.todayPreliminary)).toContainText('Preliminary');
  // Once confirmed, the label goes away.
  await show(page, 'Chat');
  await page.getByTestId(T.reviewConfirmAll).click();
  await show(page, 'Picture');
  await expect(page.getByTestId(T.todayPreliminary)).toHaveCount(0);
});

test('PR #39 P1: completing every step of plan C keeps the plan view working', async ({ page }) => {
  await demoPlanC(page);
  for (const id of ['C:goal:golden:jordan:home', 'C:topup'])
    await action(page, id).getByTestId(T.actionAccept).click();
  const report = async (id: string, dollars: string) => {
    const a = action(page, id);
    await a.getByTestId(T.actionReportAmount).fill(dollars);
    await a.getByTestId(T.actionReport).click();
  };
  await report('C:reserve', '18000');
  await report('C:goal:golden:jordan:home', '45000');
  await report('C:topup', '5400');
  await expect(page.locator('[data-plan-status="complete"]')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Done' })).toContainText('Target reached');
  await expect(page.getByTestId(T.planAction)).toHaveCount(6);
});

test('PR #39 P2: a home already funded plans only the post-purchase top-up', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByTestId(T.loadDemoHousehold).click();
  await show(page, 'Picture');
  await page.getByRole('button', { name: 'Edit goal details' }).click();
  await page.locator('input[name="saved"]').fill('60000');
  await page.getByRole('button', { name: 'Save goal' }).click();
  await show(page, 'Plan');
  await page.getByTestId(T.compareOpen).click();
  await page
    .locator(`[data-testid="${T.scenarioCard}"][data-scenario="A"]`)
    .getByTestId(T.scenarioChoose)
    .click();
  await expect(page.getByTestId(T.planAction)).toHaveCount(2);
  await expect(action(page, 'A:reserve')).toHaveCount(0);
  await expect(action(page, 'A:topup')).toContainText('$1,400');
});

test('PR #39 follow-up: a reserve shortfall with no room is flagged, never complete', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByTestId(T.loadDemoHousehold).click();
  await show(page, 'Picture');
  await page.getByRole('button', { name: 'Edit goal details' }).click();
  await page.locator('input[name="saved"]').fill('60000');
  await page.getByRole('button', { name: 'Save goal' }).click();
  await show(page, 'Plan');
  await page.getByTestId(T.compareOpen).click();
  await page
    .locator(`[data-testid="${T.scenarioCard}"][data-scenario="A"]`)
    .getByTestId(T.scenarioChoose)
    .click();
  await action(page, 'A:topup').getByTestId(T.actionAccept).click();

  await show(page, 'Chat');
  await page.getByText('Enter quick numbers instead').click();
  const field = (f: string) =>
    page.locator(`[data-testid="${T.quickNumbersField}"][data-field="${f}"]`);
  await field('takeHomeIncome').fill('7100');
  await field('savingsContribution').fill('900');
  await page.getByTestId(T.quickNumbersSave).click();

  await show(page, 'Plan');
  const flagged = page.locator('[data-plan-status="infeasible"]');
  await expect(flagged).toBeVisible();
  await expect(flagged).toContainText('$23,400');
  await expect(page.locator('[data-plan-status="complete"]')).toHaveCount(0);
  await expect(action(page, 'A:topup')).toBeVisible();
});
