import { expect, test, type Page } from '@playwright/test';
import { EMERGENCY_SCRIPT } from '../src/lib/advisor/script';
import { TEST_IDS as T } from '../src/lib/testids';

/**
 * Natural Conversations PR 3, in the browser against the real server (local mode, no AI): four
 * unscripted conversations from the evaluation set, end to end. Facts wait for "Looks right";
 * plan steps and contributions wait for a click; a deposit is never offered as a balance.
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
const field = (page: Page, f: string) =>
  page.locator(`[data-testid="${T.quickNumbersField}"][data-field="${f}"]`);
const step = (page: Page) =>
  page.locator(`[data-testid="${T.planAction}"][data-action="planned:reserve"]`);

/** The fictional household, entered on the Quick numbers card (confirmed by entry). */
async function household(page: Page, extra: [string, string][] = []) {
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
    ...extra,
  ])
    await field(page, f).fill(v);
  await page.getByTestId(T.quickNumbersSave).click();
}

test('a vague start becomes a confirmed, accepted plan only through the person’s clicks', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByTestId(T.landingInput).fill('I just want to feel more secure about money.');
  await page.getByTestId(T.startWithGoal).click();
  await expect(page.getByTestId(T.advisorBubble)).toHaveCount(2);

  await say(page, EMERGENCY_SCRIPT[1].message);
  // Nothing counts until "Looks right".
  await show(page, 'Chat');
  await expect(page.getByTestId(T.reviewCard)).toBeVisible();
  await page.getByTestId(T.reviewConfirmAll).click();
  await show(page, 'Picture');
  await expect(page.getByTestId(T.safetyRunway).first()).toHaveText('2.4');

  await say(page, 'What are our options?');
  await say(page, "Let's go with the recommended amount.");
  await show(page, 'Plan');
  await expect(step(page).getByTestId(T.actionStatus)).toHaveText('Proposed');
  await step(page).getByTestId(T.actionAccept).click();
  await expect(step(page).getByTestId(T.actionStatus)).toHaveText('Accepted — not started');
});

test('a corrected balance is a proposal until confirmed, then the engine uses it', async ({
  page,
}) => {
  await household(page);
  await show(page, 'Picture');
  await expect(page.getByTestId(T.safetyRunway).first()).toHaveText('2.4');

  await say(page, 'Actually our emergency savings are $10,000, not $12,000.');
  await expect(page.getByTestId(T.pendingChange).first()).toContainText('$10,000');
  await show(page, 'Picture');
  await expect(page.getByTestId(T.safetyRunway).first()).toHaveText('2.4');

  await show(page, 'Chat');
  await page.getByTestId(T.reviewConfirmAll).click();
  await show(page, 'Picture');
  await expect(page.getByTestId(T.safetyRunway).first()).toHaveText(/^2(\.0)?$/);
});

test('a deposit with no plan step is never offered as a new balance', async ({ page }) => {
  await household(page, [['eligibleInvestments', '90000']]);
  await say(page, 'I invested $500 this month.');
  await expect(page.getByTestId(T.reviewCard)).toHaveCount(0);
  await expect(page.getByTestId(T.confirmCard)).toHaveCount(0);
  await say(page, 'I put $500 into our emergency savings today.');
  await expect(page.getByTestId(T.reviewCard)).toHaveCount(0);
  await show(page, 'Picture');
  await expect(page.getByTestId(T.safetyRunway).first()).toHaveText('2.4');
});

test('a yearly income is asked about, never converted, and the monthly answer is used', async ({
  page,
}) => {
  await household(page);
  await say(page, 'We take home $48,000 a year.');
  await expect(page.getByTestId(T.advisorBubble).last()).toContainText('won’t convert $48,000');
  await expect(page.getByTestId(T.reviewCard)).toHaveCount(0);
  await say(page, 'We take home $9,000 a month.');
  await expect(page.getByTestId(T.pendingChange).first()).toContainText('$9,000');
});

test('the same amount as a deposit and as a balance: only the balance is offered', async ({
  page,
}) => {
  await household(page);
  await say(page, 'I invested $500 this month. Our emergency savings are $500');
  const pending = page.getByTestId(T.pendingChange);
  await expect(pending).toHaveCount(1);
  await expect(pending.first()).toContainText('$500');
  await page.getByTestId(T.reviewConfirmAll).click();
  await show(page, 'Picture');
  await expect(page.getByTestId(T.safetyRunway).first()).toHaveText('0.1');
});

test('“Should I accept this step?” explains; it never brings up a card', async ({ page }) => {
  await household(page);
  await say(page, "Let's go with the recommended one");
  await say(page, 'Should I accept this step?');
  await say(page, 'What would happen if I accept it?');
  await expect(page.getByTestId(T.confirmCard)).toHaveCount(0);
  await show(page, 'Plan');
  await expect(step(page).getByTestId(T.actionStatus)).toHaveText('Proposed');
});

test('asking to accept shows a card; a question does not; only the click accepts', async ({
  page,
}) => {
  await household(page);
  await say(page, "Let's go with the recommended one");
  await show(page, 'Plan');
  await expect(step(page).getByTestId(T.actionStatus)).toHaveText('Proposed');

  await say(page, 'What does this step actually mean for us?');
  await expect(page.getByTestId(T.confirmCard)).toHaveCount(0);

  await say(page, 'Sounds good, accept the emergency savings step.');
  const card = page.getByTestId(T.confirmCard);
  await expect(card).toBeVisible();
  await show(page, 'Plan');
  await expect(step(page).getByTestId(T.actionStatus)).toHaveText('Proposed');
  await show(page, 'Chat');
  await card.getByTestId(T.confirmNo).click();
  await show(page, 'Plan');
  await expect(step(page).getByTestId(T.actionStatus)).toHaveText('Proposed');

  await say(page, 'Yes, accept it');
  await page.getByTestId(T.confirmCard).getByTestId(T.confirmYes).click();
  await show(page, 'Plan');
  await expect(step(page).getByTestId(T.actionStatus)).toHaveText('Accepted — not started');
});
