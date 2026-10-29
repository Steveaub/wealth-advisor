import { expect, test, type Page } from '@playwright/test';
import { GOLDEN_SCRIPT } from '../src/lib/advisor/script';
import { TEST_IDS as T } from '../src/lib/testids';

/**
 * The founder walkthrough (spec §10) as one golden journey, run on desktop and at phone width,
 * with no Gemini key. Figures are the golden values of spec §2.2–2.3.
 */
const step = (id: string) => GOLDEN_SCRIPT.find((s) => s.id === id)!.message;

/** On phone widths the panes are tabs; on desktop they are side by side. */
async function show(page: Page, name: 'Chat' | 'Picture' | 'Plan') {
  const tab = page.getByRole('tab', { name, exact: true });
  if (await tab.isVisible()) await tab.click();
}

async function send(page: Page, text: string) {
  await show(page, 'Chat');
  const before = await page.getByTestId(T.advisorBubble).count();
  await page.getByTestId(T.chatInput).fill(text);
  await page.getByTestId(T.chatSend).click();
  await expect(page.getByTestId(T.advisorBubble)).toHaveCount(before + 1);
  await expect(page.getByTestId(T.modeBadge).last()).toHaveText('Scripted demo advisor');
}

async function confirmAll(page: Page) {
  await show(page, 'Chat');
  await page.getByTestId(T.reviewConfirmAll).click();
  await expect(page.getByTestId(T.reviewCard)).toHaveCount(0);
}

async function start(page: Page, entry: 'goal' | 'numbers') {
  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByTestId(entry === 'goal' ? T.startWithGoal : T.startWithNumbers).click();
}

const figure = (page: Page, id: string) => page.getByTestId(id).first();
const action = (page: Page, id: string) =>
  page.locator(`[data-testid="${T.planAction}"][data-action="${id}"]`);
const HOME = 'C:goal:goal:home';

test('golden journey: goal → profile → picture → compare → plan → progress', async ({ page }) => {
  await start(page, 'goal');

  // Steps 2–4: discovery in four scripted messages, each confirmed with one click.
  await send(page, step('goal'));
  await confirmAll(page);
  await send(page, step('cashflow'));
  await confirmAll(page);
  await show(page, 'Picture');
  await expect(figure(page, T.todaySpending)).toHaveText('$6,200');
  await expect(figure(page, T.todayRoom)).toHaveText('$2,300');

  await send(page, step('balances'));
  await confirmAll(page);
  await show(page, 'Picture');
  await expect(figure(page, T.safetyRunway)).toHaveText('2.4');
  await expect(figure(page, T.safetyTarget)).toHaveText('$30,000');
  await expect(figure(page, T.safetyGap)).toHaveText('$18,000');
  await expect(figure(page, T.freedomFunded)).toHaveText('0.4 of 12');
  await expect(figure(page, T.todayUnassigned)).toHaveText('$800');
  await page.getByTestId(T.howCalculated).first().click();
  const panel = page.getByTestId(T.howCalculatedPanel).first();
  await expect(panel).toContainText('2026-10-29.1');
  await expect(panel).toContainText(/Method/);

  // Step 5: the home goal and its verdict.
  await send(page, step('home'));
  await confirmAll(page);
  await show(page, 'Picture');
  await expect(page.getByTestId(T.homeVerdict)).toContainText('42');

  // Step 6: a correction is a pending change until confirmed, then every figure follows.
  await send(page, 'Actually necessities are $4,200.');
  await expect(page.getByTestId(T.pendingChange)).toBeVisible();
  await confirmAll(page);
  await show(page, 'Picture');
  await expect(figure(page, T.todaySpending)).toHaveText('$6,400');
  await expect(figure(page, T.todayRoom)).toHaveText('$2,100');
  await send(page, 'Actually necessities are $4,000.');
  await confirmAll(page);
  await show(page, 'Picture');
  await expect(figure(page, T.todaySpending)).toHaveText('$6,200');

  // Step 7: compare A–D and choose C.
  await show(page, 'Plan');
  await page.getByTestId(T.compareOpen).click();
  await expect(page.getByTestId(T.scenarioCard)).toHaveCount(4);
  const c = page.locator(`[data-testid="${T.scenarioCard}"][data-scenario="C"]`);
  await expect(c.getByTestId(T.cutWindow)).toBeVisible();
  await c.getByRole('button', { name: 'What if travel comes back sooner?' }).click();
  await expect(c.getByTestId(T.sensitivityTable)).toContainText('39');
  await c.getByTestId(T.scenarioChoose).click();

  // Step 8: six proposed actions; accept the five required ones.
  await expect(page.getByTestId(T.planAction)).toHaveCount(6);
  for (const id of [
    'C:cut:discretionaryTravelSpending',
    'C:reserve',
    HOME,
    'C:info:debtInterestRate',
    'C:topup',
  ])
    await action(page, id).getByTestId(T.actionAccept).click();
  await expect(action(page, 'C:assign-unallocated').getByTestId(T.actionAccept)).toBeVisible();
  const cut = action(page, 'C:cut:discretionaryTravelSpending');
  await expect(cut.getByTestId(T.actionStatus)).toHaveText('Accepted — not started');

  // Step 9: report starting the cut, then a contribution; nothing claims verification.
  await cut.getByTestId(T.actionStarted).click();
  await expect(cut.getByTestId(T.actionStatus)).toHaveText('Started · you reported');
  const reserve = action(page, 'C:reserve');
  await reserve.getByTestId(T.actionReportAmount).fill('2000');
  await reserve.getByTestId(T.actionReport).click();
  await expect(reserve.getByTestId(T.provenanceBadge).first()).toContainText(
    'reported · not verified',
  );
  await expect(action(page, HOME).getByTestId(T.actionStatus)).toContainText(
    'Waiting — starts when',
  );
  await show(page, 'Picture');
  await expect(figure(page, T.safetyRunway)).toHaveText('2.8');
  await show(page, 'Chat');
  await expect(page.getByTestId(T.whatChanged)).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/(?<!not )\bverified\b/i);

  // Step 10: reload restores everything.
  await page.reload();
  await show(page, 'Picture');
  await expect(figure(page, T.safetyRunway)).toHaveText('2.8');
  await show(page, 'Plan');
  await expect(page.getByTestId(T.planAction)).toHaveCount(6);
});

test('finances-first: blank travel is preliminary, never zero; same figures once given', async ({
  page,
}) => {
  await start(page, 'numbers');
  const values: Record<string, string> = {
    takeHomeIncome: '8500',
    essentialSpending: '4000',
    committedSpending: '500',
    diningEntertainmentSpending: '1000',
    emergencySavings: '12000',
    eligibleInvestments: '90000',
    savingsContribution: '1500',
  };
  const field = (f: string) =>
    page.locator(`[data-testid="${T.quickNumbersField}"][data-field="${f}"]`);
  for (const [f, v] of Object.entries(values)) await field(f).fill(v);
  await page.getByTestId(T.quickNumbersSave).click();
  await show(page, 'Picture');
  await expect(page.getByTestId(T.todayPreliminary)).toBeVisible();
  await expect(page.getByTestId(T.todaySpending)).toHaveCount(0);

  await show(page, 'Chat');
  await field('discretionaryTravelSpending').fill('700');
  await page.getByTestId(T.quickNumbersSave).click();
  await show(page, 'Picture');
  await expect(page.getByTestId(T.todayPreliminary)).toHaveCount(0);
  await expect(figure(page, T.todaySpending)).toHaveText('$6,200');
  await expect(figure(page, T.todayRoom)).toHaveText('$2,300');
  await expect(figure(page, T.safetyRunway)).toHaveText('2.4');
  await expect(page.getByTestId(T.freedomBlocked)).toBeVisible();
});

test('scripted replies are never labeled AI, even when Gemini was requested', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByText('Optional: use Gemini for the conversation').click();
  await page.getByLabel('Allow sending this fictional conversation to Gemini.').check();
  await page.getByTestId(T.startWithGoal).click();
  await send(page, step('goal'));
  await expect(page.getByTestId(T.modeNotice).last()).toContainText(
    'switched to the scripted demo advisor',
  );
  await expect(page.getByTestId(T.modeBadge).filter({ hasText: 'Gemini' })).toHaveCount(0);
});

test('a natural opening home goal starts the home journey without invented amounts', async ({
  page,
}) => {
  await start(page, 'goal');
  await send(page, 'We want to buy a home in about three years');
  const reply = page.getByTestId(T.advisorBubble).last();
  await expect(reply).toContainText('A home in about three years');
  await expect(reply).toContainText('what comes in each month after tax');
  await expect(reply).not.toContainText(/household|kids|married/i);
  const card = page.getByTestId(T.reviewCard);
  await expect(card).toContainText('Home');
  await expect(card).not.toContainText('$');
  // One request only: the server's per-minute limit is shared by the whole suite. Continuing the
  // walkthrough from this opening is covered by the scripted-advisor unit tests.
  await confirmAll(page);
});
