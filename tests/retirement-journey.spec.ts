import { expect, expectSaved, test, type Page } from './fixtures/test';
import { RETIREMENT_SCRIPT, scriptedTurn } from '../src/lib/advisor/script';
import { TEST_IDS as T } from '../src/lib/testids';

/**
 * Guided Experiences R1, end to end on desktop and phone: goal → numbers → Lifestyle coverage →
 * amounts and their trade-offs → an approved investment step → a reported contribution →
 * updated coverage, kept after a reload. No growth, no dates.
 */
async function show(page: Page, name: 'Chat' | 'Picture' | 'Plan') {
  const tab = page.getByRole('tab', { name, exact: true });
  if (await tab.isVisible()) await tab.click();
}
const message = (id: string) => RETIREMENT_SCRIPT.find((s) => s.id === id)!.message;
const card = (page: Page, id: string) =>
  page.locator(`[data-testid="${T.scenarioCard}"][data-scenario="${id}"]`);

test('retirement: coverage, trade-offs, an approved investment step, a report and reload', async ({
  page,
}) => {
  // The scripted advisor, answered in the test so the suite's shared rate limit is untouched.
  await page.route('**/api/advisor', async (route) => {
    const body = route.request().postDataJSON();
    await route.fulfill({ json: scriptedTurn(body.message, body.turnId) });
  });
  const confirmAll = async () => {
    await show(page, 'Chat');
    await page.getByTestId(T.reviewConfirmAll).click();
    await expect(page.getByTestId(T.reviewCard)).toHaveCount(0);
  };
  const useTry = async (id: string, replies: number) => {
    await show(page, 'Chat');
    await page.getByRole('button', { name: `Try: “${message(id)}”` }).click();
    await expect(page.getByTestId(T.chatInput)).toHaveValue(message(id));
    await page.getByTestId(T.chatSend).click();
    await expect(page.getByTestId(T.advisorBubble)).toHaveCount(replies);
  };

  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByRole('button', { name: 'Plan for retirement' }).click();
  await expect(page.getByTestId(T.landingInput)).toHaveValue(message('goal'));
  await page.getByTestId(T.startWithGoal).click();
  await expect(page.getByTestId(T.advisorBubble)).toHaveCount(2);
  await expect(page.getByTestId(T.advisorBubble).last()).toContainText("I won't predict a date");
  await show(page, 'Chat');
  await expect(page.getByTestId(T.reviewCard)).toContainText('Retirement');
  await confirmAll();

  // Discovery, then today's Lifestyle coverage at the illustrative 4% rate.
  await useTry('numbers', 3);
  await confirmAll();
  await show(page, 'Picture');
  await expect(page.getByTestId(T.freedomFunded).first()).toHaveText('0.4 of 12 months per year');
  await expect(page.getByTestId(T.freedomInvestments).first()).toHaveText('$90,000');
  await expect(page.getByTestId(T.homeVerdict).first()).toContainText(
    'Lifestyle coverage today: 0.4 of 12 months per year',
  );

  // Trade-offs: what each amount would add as a plain sum; no growth, no dates, no pick made.
  await useTry('options', 4);
  await show(page, 'Plan');
  const summary = page.getByTestId(T.retirementSummary);
  await expect(summary).toContainText('could pay for $3,600 a year at an illustrative 4%');
  await expect(summary).toContainText('$2,500,000, so $2,410,000 more would be needed');
  const plan = page.locator('#pane-plan');
  await expect(plan).toContainText('doesn’t predict investment growth or a retirement date');
  await expect(plan).toContainText('emergency savings are $18,000 below their target');
  await expect(card(page, 'invest-planned')).toContainText('$18,000');
  await expect(card(page, 'invest-planned')).toContainText('0.5 of 12 months per year');
  await expect(card(page, 'invest-all')).toContainText('0.6 of 12 months per year');
  await expect(plan).not.toContainText('Recommended');
  await expect(plan).not.toContainText(/\bmonth \d+\b|\bin \d+ (months|years)\b|\bby 20\d\d\b/i);
  await page.getByTestId(T.investCustomInput).fill('5000');
  await page.getByTestId(T.investCustomSubmit).click();
  await expect(card(page, 'invest-custom-500000')).toContainText('more than the $2,300');
  await expect(card(page, 'invest-custom-500000').getByTestId(T.scenarioChoose)).toHaveCount(0);

  // Decide: one investment step, proposed; nothing is invested until it is accepted.
  await useTry('choose', 5);
  await show(page, 'Plan');
  const step = page.locator(`[data-testid="${T.planAction}"][data-action="invest-planned:invest"]`);
  await expect(step).toContainText('Invest $1,500 a month in your eligible investments');
  await expect(step).toContainText('No end date is shown');
  await expect(step.getByTestId(T.actionReport)).toHaveText('Accept and report');
  await step.getByTestId(T.actionAccept).click();
  await expect(step.getByTestId(T.actionStatus)).toHaveText('Accepted — not started');

  // Act and track: a fictional contribution, reported and never verified.
  await step.getByTestId(T.actionReportAmount).fill('18000');
  await step.getByTestId(T.actionReport).click();
  await expect(step.getByTestId(T.provenanceBadge).first()).toContainText(
    'reported · not verified',
  );
  await expect(page.locator('[data-plan-status]')).toHaveCount(0);
  await show(page, 'Picture');
  await expect(page.getByTestId(T.freedomInvestments).first()).toHaveText('$108,000');
  await expect(page.getByTestId(T.freedomFunded).first()).toHaveText('0.5 of 12 months per year');
  await expect(
    page.locator('section[aria-labelledby="freedom-title"]').getByTestId(T.provenanceBadge),
  ).toHaveText('reported · not verified');
  await expect(page.locator('body')).not.toContainText(/(?<!not )\bverified\b/i);

  await expectSaved(page);
  await page.reload();
  await show(page, 'Picture');
  await expect(page.getByTestId(T.freedomInvestments).first()).toHaveText('$108,000');
  await show(page, 'Plan');
  await expect(step.getByTestId(T.actionStatus)).toContainText('Started');
});
