import { expect, expectSaved, test, type Page } from './fixtures/test';
import { TEST_IDS as T } from '../src/lib/testids';

/**
 * Natural conversations PR 2, end to end against the real server (local mode, no AI): the
 * person types their own words; the server reads them as requests, validates them against the
 * engine view, and the app shows options or a confirmation card. Nothing is accepted or
 * reported until the person clicks.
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

test('emergency savings in your own words: options, a typed amount, accept and report by card', async ({
  page,
}) => {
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
    await field(page, f).fill(v);
  await page.getByTestId(T.quickNumbersSave).click();

  // "Show me options", in words the script does not know.
  await say(page, 'Can you show me some options?');
  await expect(page.getByTestId(T.modeBadge).last()).toHaveText('Local fallback');
  await show(page, 'Plan');
  await expect(page.getByTestId(T.reserveRecommendation)).toContainText('$1,500 a month');

  // A typed amount from the conversation becomes an option, with engine figures.
  await say(page, 'What if we saved $1,000 a month?');
  await show(page, 'Plan');
  await expect(
    page.locator(`[data-testid="${T.scenarioCard}"][data-scenario="custom-100000"]`),
  ).toContainText('In 18 months');

  // Choosing proposes steps; nothing is accepted.
  await say(page, "Let's go with the recommended one");
  await show(page, 'Plan');
  const step = page.locator(`[data-testid="${T.planAction}"][data-action="planned:reserve"]`);
  await expect(step.getByTestId(T.actionStatus)).toHaveText('Proposed');

  // "Accept it" only shows a card; the step changes on the click.
  await say(page, 'Yes, accept it');
  const card = page.getByTestId(T.confirmCard);
  await expect(card).toContainText('Add “Set aside $1,500 a month to emergency cash');
  await show(page, 'Plan');
  await expect(step.getByTestId(T.actionStatus)).toHaveText('Proposed');
  await show(page, 'Chat');
  await card.getByTestId(T.confirmYes).click();
  await expect(card).toHaveCount(0);
  await show(page, 'Plan');
  await expect(step.getByTestId(T.actionStatus)).toHaveText('Accepted — not started');

  // A described contribution is a card too; "Not now" changes nothing.
  await say(page, 'I moved $500 to emergency savings');
  await expect(card).toContainText('Report $500 to emergency cash');
  await expect(card).toContainText('reported · not verified');
  await card.getByTestId(T.confirmNo).click();
  await show(page, 'Picture');
  await expect(page.getByTestId(T.safetyRunway).first()).toHaveText('2.4');

  // Asked again and confirmed: counted once, labeled reported, kept after a reload.
  await say(page, 'I moved $500 to emergency savings');
  await page.getByTestId(T.confirmCard).getByTestId(T.confirmYes).click();
  await show(page, 'Picture');
  await expect(page.getByTestId(T.safetyRunway).first()).toHaveText('2.5');
  await show(page, 'Plan');
  await expect(step.getByTestId(T.provenanceBadge).first()).toContainText(
    'reported · not verified',
  );
  await expectSaved(page);
  await page.reload();
  await show(page, 'Picture');
  await expect(page.getByTestId(T.safetyRunway).first()).toHaveText('2.5');
});

test('a hypothetical or negated sentence never drafts a report', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByTestId(T.loadDemoHousehold).click();
  await say(page, 'If I moved $500 to emergency savings, would that help?');
  await say(page, "We haven't moved $500 yet");
  await expect(page.getByTestId(T.confirmCard)).toHaveCount(0);
});

test('home in your own words: compare, choose C, report to the reserve by card', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByTestId(T.loadDemoHousehold).click();
  await say(page, 'Can you show me some options?');
  await show(page, 'Plan');
  await expect(page.getByTestId(T.scenarioCard)).toHaveCount(4);
  await say(page, "Let's go with option C");
  await show(page, 'Plan');
  await expect(page.getByTestId(T.planAction)).toHaveCount(6);
  // Several steps are proposed, so "accept it" is ambiguous: no card, nothing accepted.
  await say(page, 'Yes, accept it');
  await expect(page.getByTestId(T.confirmCard)).toHaveCount(0);
  const reserve = page.locator(`[data-testid="${T.planAction}"][data-action="C:reserve"]`);
  await show(page, 'Plan');
  await reserve.getByTestId(T.actionAccept).click();
  await say(page, 'I moved $2,000 to emergency savings');
  const card = page.getByTestId(T.confirmCard);
  await expect(card).toContainText('Report $2,000 to emergency cash');
  await card.getByTestId(T.confirmYes).click();
  await show(page, 'Picture');
  await expect(page.getByTestId(T.safetyRunway).first()).toHaveText('2.8');
});

test('retirement in your own words: a typed amount, choose, accept and report by card', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByRole('button', { name: 'Plan for retirement' }).click();
  await page.getByTestId(T.startWithGoal).click();
  await expect(page.getByTestId(T.advisorBubble)).toHaveCount(2);
  await show(page, 'Chat');
  await page.getByRole('button', { name: /^Try:/ }).click();
  await page.getByTestId(T.chatSend).click();
  await expect(page.getByTestId(T.advisorBubble)).toHaveCount(3);
  await show(page, 'Chat');
  await page.getByTestId(T.reviewConfirmAll).click();

  await say(page, 'What if we invested $1,000 a month?');
  await show(page, 'Plan');
  await expect(
    page.locator(`[data-testid="${T.scenarioCard}"][data-scenario="invest-custom-100000"]`),
  ).toContainText('$12,000');
  await say(page, "Let's go with our planned savings");
  await say(page, 'Accept it');
  const card = page.getByTestId(T.confirmCard);
  await expect(card).toContainText('Add “Invest $1,500 a month');
  await card.getByTestId(T.confirmYes).click();
  await say(page, 'I invested $18,000 this year');
  await expect(card).toContainText('Report $18,000 to investments');
  await card.getByTestId(T.confirmYes).click();
  await show(page, 'Picture');
  await expect(page.getByTestId(T.freedomFunded).first()).toHaveText('0.5 of 12 months per year');
  await expect(page.getByTestId(T.freedomInvestments).first()).toHaveText('$108,000');
});

test('with accepted steps, choosing another option asks before replacing the plan', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByTestId(T.loadDemoHousehold).click();
  await say(page, "Let's go with option C");
  await show(page, 'Plan');
  const reserve = page.locator(`[data-testid="${T.planAction}"][data-action="C:reserve"]`);
  await reserve.getByTestId(T.actionAccept).click();

  await say(page, "Let's go with option A");
  const card = page.getByTestId(T.confirmCard);
  await expect(card).toContainText('Replace your current plan with');
  await card.getByTestId(T.confirmNo).click();
  await show(page, 'Plan');
  await expect(reserve.getByTestId(T.actionStatus)).not.toHaveText('Proposed');

  await say(page, "Let's go with option A");
  await page.getByTestId(T.confirmCard).getByTestId(T.confirmYes).click();
  await show(page, 'Plan');
  await expect(
    page.locator(`[data-testid="${T.planAction}"][data-action="A:topup"]`),
  ).toBeVisible();
});
