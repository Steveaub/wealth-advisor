import { expect, expectSaved, test, type Page } from './fixtures/test';
import { EMERGENCY_SCRIPT, scriptedTurn } from '../src/lib/advisor/script';
import { TEST_IDS as T } from '../src/lib/testids';

/**
 * Guided Experiences E1, end to end on desktop and phone: goal → numbers → Safety → options →
 * an approved plan step → a reported contribution → updated Safety, kept after a reload.
 */
async function show(page: Page, name: 'Chat' | 'Picture' | 'Plan') {
  const tab = page.getByRole('tab', { name, exact: true });
  if (await tab.isVisible()) await tab.click();
}
const message = (id: string) => EMERGENCY_SCRIPT.find((s) => s.id === id)!.message;
const card = (page: Page, id: string) =>
  page.locator(`[data-testid="${T.scenarioCard}"][data-scenario="${id}"]`);

test('emergency savings: recommendation, approval, a reported contribution and reload', async ({
  page,
}) => {
  // The scripted advisor, answered in the test so the suite's shared rate limit is untouched.
  await page.route('**/api/advisor', async (route) => {
    const body = route.request().postDataJSON();
    await route.fulfill({ json: scriptedTurn(body.message, body.turnId) });
  });
  const useTry = async (id: string, replies: number) => {
    await show(page, 'Chat');
    // The next suggestion is this journey's next step; typing your own words works the same.
    await page.getByRole('button', { name: `Try: “${message(id)}”` }).click();
    await expect(page.getByTestId(T.chatInput)).toHaveValue(message(id));
    await page.getByTestId(T.chatSend).click();
    await expect(page.getByTestId(T.advisorBubble)).toHaveCount(replies);
  };

  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByRole('button', { name: 'Build emergency savings' }).click();
  await expect(page.getByTestId(T.landingInput)).toHaveValue(message('goal'));
  await page.getByTestId(T.startWithGoal).click();
  await expect(page.getByTestId(T.advisorBubble)).toHaveCount(2);
  await expect(page.getByTestId(T.advisorBubble).last()).toContainText('emergency savings');

  // Discovery: the numbers are proposals until confirmed, then Safety fills in.
  await useTry('numbers', 3);
  await show(page, 'Chat');
  await page.getByTestId(T.reviewConfirmAll).click();
  await expect(page.getByTestId(T.reviewCard)).toHaveCount(0);
  await show(page, 'Picture');
  await expect(page.getByTestId(T.safetyRunway).first()).toHaveText('2.4');
  await expect(page.getByTestId(T.safetyTarget).first()).toHaveText('$30,000');
  await expect(page.getByTestId(T.safetyGap).first()).toHaveText('$18,000');

  // Options: a recommendation with its trade-off, the alternative, and a typed amount.
  await useTry('options', 4);
  await show(page, 'Plan');
  const advice = page.getByTestId(T.reserveRecommendation);
  await expect(advice).toContainText('Recommended: your planned $1,500 a month');
  await expect(advice).toContainText('in 12 months');
  await expect(advice).toContainText('keeps $800 a month available for other goals');
  await expect(advice).toContainText('in 8 months, 4 sooner, but would leave nothing');
  await expect(card(page, 'all')).toContainText('In 8 months');
  await page.getByTestId(T.reserveCustomInput).fill('1000');
  await page.getByTestId(T.reserveCustomSubmit).click();
  await expect(card(page, 'custom-100000')).toContainText('In 18 months');
  await page.getByTestId(T.reserveCustomInput).fill('5000');
  await page.getByTestId(T.reserveCustomSubmit).click();
  await expect(card(page, 'custom-500000')).toContainText('more than the $2,300');
  await expect(card(page, 'custom-500000').getByTestId(T.scenarioChoose)).toHaveCount(0);

  // Decide: the advisor proposes the step; nothing is set aside until it is accepted.
  await useTry('choose', 5);
  await show(page, 'Plan');
  const step = page.locator(`[data-testid="${T.planAction}"][data-action="planned:reserve"]`);
  await expect(step).toContainText('Set aside $1,500 a month');
  // Reporting before accepting is itself an explicit acceptance, and says so.
  await expect(step.getByTestId(T.actionReport)).toHaveText('Accept and report');
  await step.getByTestId(T.actionAccept).click();
  await expect(step.getByTestId(T.actionStatus)).toHaveText('Accepted — not started');

  // Act and track: a fictional contribution is reported, never verified.
  await step.getByTestId(T.actionReportAmount).fill('1500');
  await step.getByTestId(T.actionReport).click();
  await expect(step.getByTestId(T.provenanceBadge).first()).toContainText(
    'reported · not verified',
  );
  // Progress is not a change of numbers: the plan stays current, with no review prompt.
  await expect(page.locator('[data-plan-status]')).toHaveCount(0);
  await show(page, 'Picture');
  await expect(page.getByTestId(T.safetyRunway).first()).toHaveText('2.7');
  await expect(page.locator('body')).not.toContainText(/(?<!not )\bverified\b/i);

  await expectSaved(page);
  await page.reload();
  await show(page, 'Picture');
  await expect(page.getByTestId(T.safetyRunway).first()).toHaveText('2.7');
  await show(page, 'Plan');
  await expect(step.getByTestId(T.actionStatus)).toContainText('Started');
});
