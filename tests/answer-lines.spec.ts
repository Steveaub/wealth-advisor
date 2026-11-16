import { expect, test, type Page } from '@playwright/test';
import { EMERGENCY_SCRIPT, scriptedTurn } from '../src/lib/advisor/script';
import { TEST_IDS as T } from '../src/lib/testids';

/**
 * P2 answer lines, end to end through the real advisor route (local mode, no model): the chat's
 * answer and the views show the same engine figures, including an amount named in the very
 * message that asks, and nothing is confirmed or chosen by asking.
 */
async function show(page: Page, name: 'Chat' | 'Picture' | 'Plan') {
  const tab = page.getByRole('tab', { name, exact: true });
  if (await tab.isVisible()) await tab.click();
}
const message = (id: string) => EMERGENCY_SCRIPT.find((s) => s.id === id)!.message;

test('a timeline question with a new amount: the chat and the Plan view agree', async ({
  page,
}) => {
  // Scripted journey steps are answered in the test; the questions go to the real route.
  await page.route('**/api/advisor', async (route) => {
    const body = route.request().postDataJSON();
    const scripted = scriptedTurn(body.message, body.turnId);
    if (scripted) await route.fulfill({ json: scripted });
    else await route.continue();
  });
  const say = async (text: string, replies: number) => {
    await show(page, 'Chat');
    await page.getByTestId(T.chatInput).fill(text);
    await page.getByTestId(T.chatSend).click();
    await expect(page.getByTestId(T.advisorBubble)).toHaveCount(replies);
    return page.getByTestId(T.advisorBubble).last();
  };

  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByRole('button', { name: 'Build emergency savings' }).click();
  await page.getByTestId(T.startWithGoal).click();
  await expect(page.getByTestId(T.advisorBubble)).toHaveCount(2);
  await say(message('numbers'), 3);
  await show(page, 'Chat');
  await page.getByTestId(T.reviewConfirmAll).click();
  await expect(page.getByTestId(T.reviewCard)).toHaveCount(0);

  const coverage = await say('How many months does our emergency cash cover?', 4);
  await expect(coverage).toContainText('Your emergency cash of $12,000 covers about 2.4 months');
  await expect(coverage).toContainText('This uses only numbers you’ve confirmed.');
  await show(page, 'Picture');
  await expect(page.getByTestId(T.safetyRunway).first()).toHaveText('2.4');

  const timeline = await say(
    'What if we saved $1,000 a month? How long until the reserve is full?',
    5,
  );
  await expect(timeline).toContainText(
    'At $1,000 a month, you’d reach your $30,000 emergency savings target in about 18 months.',
  );
  await show(page, 'Plan');
  const tried = page.locator(`[data-testid="${T.scenarioCard}"][data-scenario="custom-100000"]`);
  await expect(tried).toContainText('In 18 months');
  // Asking chose nothing: no plan step exists yet.
  await expect(page.getByTestId(T.planAction)).toHaveCount(0);
});
