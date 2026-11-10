import { expect, test, type Page } from '@playwright/test';
import { TEST_IDS as T } from '../src/lib/testids';

/**
 * PR #46, fourth independent review: every way of reporting a contribution (the chat's report
 * card and the Plan view's report form) is checked against the balance it was prepared for, in
 * the same store step that would add it. Fictional household: $12,000 emergency savings, a
 * $5,000 monthly runway basis, so the runway reads 2.4 at $12,000, 2.5 at $12,500 and 2.6 at
 * $13,000.
 */
async function show(page: Page, name: 'Chat' | 'Picture' | 'Plan') {
  const tab = page.getByRole('tab', { name, exact: true });
  if (await tab.isVisible()) await tab.click();
}
async function say(page: Page, text: string) {
  await show(page, 'Chat');
  const before = await page.getByTestId(T.advisorBubble).count();
  await page.getByTestId(T.chatInput).fill(text);
  await page.getByTestId(T.chatSend).click();
  await expect(page.getByTestId(T.advisorBubble)).toHaveCount(before + 1);
}
const step = (page: Page) =>
  page.locator(`[data-testid="${T.planAction}"][data-action="planned:reserve"]`);
async function runway(page: Page) {
  await show(page, 'Picture');
  return page.getByTestId(T.safetyRunway).first();
}

/** The household with the emergency savings step accepted, the Plan form ready. */
async function acceptedStep(page: Page) {
  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByTestId(T.startWithNumbers).click();
  for (const [f, v] of [
    ['takeHomeIncome', '8500'],
    ['essentialSpending', '4000'],
    ['committedSpending', '500'],
    ['diningEntertainmentSpending', '1000'],
    ['discretionaryTravelSpending', '700'],
    ['emergencySavings', '12000'],
    ['savingsContribution', '1500'],
  ])
    await page.locator(`[data-testid="${T.quickNumbersField}"][data-field="${f}"]`).fill(v);
  await page.getByTestId(T.quickNumbersSave).click();
  await say(page, "Let's go with the recommended one");
  await show(page, 'Plan');
  await step(page).getByTestId(T.actionAccept).click();
  await expect(step(page).getByTestId(T.actionStatus)).toHaveText('Accepted — not started');
  await expect(await runway(page)).toHaveText('2.4');
}
async function prepareForm(page: Page, amount = '500') {
  await show(page, 'Plan');
  await step(page).getByTestId(T.actionReportAmount).fill(amount);
}
async function submitForm(page: Page) {
  await show(page, 'Plan');
  await step(page).getByTestId(T.actionReport).click();
}
async function confirmBalance(page: Page) {
  await show(page, 'Chat');
  await page.getByTestId(T.reviewConfirmAll).click();
}
async function reportFromCard(page: Page) {
  await show(page, 'Chat');
  await page.getByTestId(T.confirmCard).getByTestId(T.confirmYes).click();
}

test('a Plan form prepared before a new balance was confirmed in Chat adds nothing', async ({
  page,
}) => {
  await acceptedStep(page);
  await prepareForm(page);
  await say(page, 'Our emergency savings are now $12,500.');
  await confirmBalance(page);
  await expect(await runway(page)).toHaveText('2.5');
  await submitForm(page);
  await expect(page.getByText(/balance changed after this report was started/)).toBeVisible();
  await expect(await runway(page)).toHaveText('2.5');

  // A new contribution, entered after seeing the new balance, is still recorded.
  await prepareForm(page);
  await submitForm(page);
  await expect(await runway(page)).toHaveText('2.6');
});

test('the same $500 reported in Chat, then the stale Plan form submitted: counted once', async ({
  page,
}) => {
  await acceptedStep(page);
  await prepareForm(page);
  await say(page, 'I moved $500 into emergency savings.');
  await reportFromCard(page);
  await expect(await runway(page)).toHaveText('2.5');
  await submitForm(page);
  await expect(await runway(page)).toHaveText('2.5');
});

test('queued Plan submissions count once', async ({ page }) => {
  await acceptedStep(page);
  await prepareForm(page);
  await show(page, 'Plan');
  await step(page).getByTestId(T.actionReport).dblclick();
  await expect(await runway(page)).toHaveText('2.5');
});

for (const order of ['balance first', 'report first'] as const)
  test(`“I moved $500… now $12,500”, confirmed ${order}: $12,500, and a stale form adds nothing`, async ({
    page,
  }) => {
    await acceptedStep(page);
    await prepareForm(page);
    await say(page, 'I moved $500 into emergency savings. Our emergency savings are now $12,500.');
    if (order === 'balance first') {
      await confirmBalance(page);
      await expect(page.getByTestId(T.confirmCard)).toContainText(/balance changed/);
    } else {
      await reportFromCard(page);
      await confirmBalance(page);
    }
    await expect(await runway(page)).toHaveText('2.5');
    await submitForm(page);
    await expect(await runway(page)).toHaveText('2.5');
  });
