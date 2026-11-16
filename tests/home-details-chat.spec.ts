import { expect, test, type Page } from '@playwright/test';
import { EMERGENCY_SCRIPT, scriptedTurn } from '../src/lib/advisor/script';
import { TEST_IDS as T } from '../src/lib/testids';

/**
 * P3 end to end through the real advisor route (local mode, no model): home details said in
 * chat are noted on the home goal, confirmed with "Looks right", shown unchanged in Edit goal
 * details, used by the home comparison, and a chat correction waits for review. The chat's
 * answer is checked against the Plan view's own option card. Fictional data only.
 */
async function show(page: Page, name: 'Chat' | 'Picture' | 'Plan') {
  const tab = page.getByRole('tab', { name, exact: true });
  if (await tab.isVisible()) await tab.click();
}
const message = (id: string) => EMERGENCY_SCRIPT.find((s) => s.id === id)!.message;

test('home details from chat: review, the goal form, the comparison and a correction agree', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.route('**/api/advisor', async (route) => {
    const body = route.request().postDataJSON();
    const scripted = scriptedTurn(body.message, body.turnId);
    if (scripted) await route.fulfill({ json: scripted });
    else await route.continue();
  });
  let replies = 2;
  const say = async (text: string) => {
    await show(page, 'Chat');
    await page.getByTestId(T.chatInput).fill(text);
    await page.getByTestId(T.chatSend).click();
    await expect(page.getByTestId(T.advisorBubble)).toHaveCount(++replies);
    return page.getByTestId(T.advisorBubble).last();
  };
  const confirm = async () => {
    await show(page, 'Chat');
    await page.getByTestId(T.reviewConfirmAll).click();
    await expect(page.getByTestId(T.reviewCard)).toHaveCount(0);
  };

  // The guided household's confirmed cash flow, then the home in the person's own words.
  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByRole('button', { name: 'Build emergency savings' }).click();
  await page.getByTestId(T.startWithGoal).click();
  await expect(page.getByTestId(T.advisorBubble)).toHaveCount(2);
  await say(message('numbers'));
  await confirm();

  await say(
    'We want to buy a house. We’ve saved $20,000 toward the down payment, our rent is $2,000 a month, and we expect housing costs of about $2,600 a month after buying.',
  );
  await show(page, 'Chat');
  await expect(page.getByTestId(T.goalDetails)).toContainText(
    'saved $20,000 · rent $2,000/mo · housing after buying $2,600/mo (estimate)',
  );
  await confirm();

  // Edit goal details shows exactly what was confirmed; the person adds the target there.
  await show(page, 'Picture');
  await page.getByRole('button', { name: 'Edit goal details' }).click();
  await expect(page.locator('input[name="saved"]')).toHaveValue('20000');
  await expect(page.locator('input[name="current"]')).toHaveValue('2000');
  await expect(page.locator('input[name="owner"]')).toHaveValue('2600');
  await expect(page.locator('input[name="targetMonth"]')).toHaveValue('');
  await page.locator('input[name="target"]').fill('60000');
  await page.getByRole('button', { name: 'Save goal' }).click();

  // The chat's answer is the Plan view's own figure.
  // The goal's verdict is the current path's (option A's) home month, as the engine reports it.
  const planMonth = async () => {
    await show(page, 'Picture');
    const verdict = page.getByTestId(T.homeVerdict).first();
    await expect(verdict).toContainText(/Home cash ready month \d+/);
    return Number(/month (\d+)/.exec((await verdict.textContent()) ?? '')?.[1]);
  };
  const before = await planMonth();
  expect(before).toBeGreaterThan(0);
  const answer = await say('When will the home cash be ready?');
  await expect(answer).toContainText(`the home cash is ready in month ${before}`);

  // A correction waits for review; the confirmed rent stays until then.
  await say('Actually we’ve saved $30,000 toward the down payment.');
  await show(page, 'Chat');
  await expect(page.getByTestId(T.pendingChange)).toContainText('saved $20,000');
  await expect(page.getByTestId(T.goalDetails)).toContainText('saved $30,000');
  await confirm();
  const after = await planMonth();
  expect(after).not.toBe(before);
  await expect(await say('When will the home cash be ready?')).toContainText(
    `the home cash is ready in month ${after}`,
  );
  await show(page, 'Picture');
  await page.getByRole('button', { name: 'Edit goal details' }).click();
  await expect(page.locator('input[name="saved"]')).toHaveValue('30000');
  // Nothing was chosen or accepted by talking.
  await show(page, 'Plan');
  await expect(page.getByTestId(T.planAction)).toHaveCount(0);
});

test('a delayed chat reply never overwrites a newer Edit goal details change (Codex PR #57)', async ({
  page,
}) => {
  test.setTimeout(60_000);
  // The rent correction's reply is held until the form edit below has been saved.
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  let heldSent!: () => void;
  const sent = new Promise<void>((r) => (heldSent = r));
  await page.route('**/api/advisor', async (route) => {
    const body = route.request().postDataJSON();
    const scripted = scriptedTurn(body.message, body.turnId);
    if (scripted) return route.fulfill({ json: scripted });
    if (String(body.message).includes('$2,100')) {
      heldSent();
      await held;
    }
    await route.continue();
  });
  let replies = 2;
  const send = async (text: string) => {
    await show(page, 'Chat');
    await page.getByTestId(T.chatInput).fill(text);
    await page.getByTestId(T.chatSend).click();
    replies++;
  };
  const say = async (text: string) => {
    await send(text);
    await expect(page.getByTestId(T.advisorBubble)).toHaveCount(replies);
    return page.getByTestId(T.advisorBubble).last();
  };
  const confirm = async () => {
    await show(page, 'Chat');
    await page.getByTestId(T.reviewConfirmAll).click();
    await expect(page.getByTestId(T.reviewCard)).toHaveCount(0);
  };
  const editGoal = async () => {
    await show(page, 'Picture');
    await page.getByRole('button', { name: 'Edit goal details' }).click();
  };

  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByRole('button', { name: 'Build emergency savings' }).click();
  await page.getByTestId(T.startWithGoal).click();
  await expect(page.getByTestId(T.advisorBubble)).toHaveCount(2);
  await say(message('numbers'));
  await confirm();
  await say(
    'We want to buy a house. We’ve saved $20,000 toward the down payment, our rent is $2,000 a month, and we expect housing costs of about $2,600 a month after buying.',
  );
  await confirm();
  // 1. A confirmed $60,000 target.
  await editGoal();
  await page.locator('input[name="target"]').fill('60000');
  await page.getByRole('button', { name: 'Save goal' }).click();

  // 2–3. The rent correction is sent; its reply is delayed.
  await send('Actually our rent is $2,100 a month.');
  await sent;
  // 4. Meanwhile the target becomes $70,000 in Edit goal details.
  await editGoal();
  await expect(page.locator('input[name="target"]')).toHaveValue('60000');
  await page.locator('input[name="target"]').fill('70000');
  await page.getByRole('button', { name: 'Save goal' }).click();
  await expect(page.getByText('target $70,000', { exact: true })).toBeVisible();

  // 5. The older reply arrives: its rent waits for review, and the review shows the new target.
  release();
  await show(page, 'Chat');
  await expect(page.getByTestId(T.advisorBubble)).toHaveCount(replies);
  await expect(page.getByTestId(T.pendingChange)).toContainText('rent $2,000/mo');
  await expect(page.getByTestId(T.goalDetails)).toContainText('rent $2,100/mo');
  await expect(page.getByTestId(T.reviewCard)).toContainText('$70,000');
  await expect(page.getByTestId(T.reviewCard)).not.toContainText('$60,000');

  // 6. Looks right: the rent changes, and the newer $70,000 target survives.
  await confirm();
  await editGoal();
  await expect(page.locator('input[name="target"]')).toHaveValue('70000');
  await expect(page.locator('input[name="current"]')).toHaveValue('2100');
  await expect(page.locator('input[name="saved"]')).toHaveValue('20000');

  // The Plan's home month and the chat's answer use that same goal.
  await show(page, 'Picture');
  const verdict = page.getByTestId(T.homeVerdict).first();
  await expect(verdict).toContainText(/Home cash ready month \d+/);
  const month = Number(/month (\d+)/.exec((await verdict.textContent()) ?? '')?.[1]);
  await expect(await say('When will the home cash be ready?')).toContainText(
    `the home cash is ready in month ${month}`,
  );
});
