import { expect, test, type Page } from '@playwright/test';
import { EMERGENCY_SCRIPT, scriptedTurn } from '../src/lib/advisor/script';
import { TEST_IDS as T } from '../src/lib/testids';

/**
 * P1b end to end through the real advisor route (local mode, no model): a pending note corrected
 * in words is replaced, not duplicated; nothing is confirmed until Looks right; Safety and the
 * chat's answer then use the same figure. A late reply never overrides a value typed meanwhile.
 * The guided household's emergency budget is $5,000 a month: cover = cash / $5,000. Fictional.
 */
async function show(page: Page, name: 'Chat' | 'Picture' | 'Plan') {
  const tab = page.getByRole('tab', { name, exact: true });
  if (await tab.isVisible()) await tab.click();
}
const message = (id: string) => EMERGENCY_SCRIPT.find((s) => s.id === id)!.message;

async function setUp(page: Page, hold?: { text: string; until: Promise<void>; hit: () => void }) {
  await page.route('**/api/advisor', async (route) => {
    const body = route.request().postDataJSON();
    const scripted = scriptedTurn(body.message, body.turnId);
    if (scripted) return route.fulfill({ json: scripted });
    if (hold && String(body.message).includes(hold.text)) {
      hold.hit();
      await hold.until;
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
  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByRole('button', { name: 'Build emergency savings' }).click();
  await page.getByTestId(T.startWithGoal).click();
  await expect(page.getByTestId(T.advisorBubble)).toHaveCount(2);
  // The household's numbers, confirmed without its emergency cash (dropped with Not right).
  await say(message('numbers'));
  await show(page, 'Chat');
  const card = page.getByTestId(T.reviewCard);
  await card.getByRole('button', { name: 'Edit' }).click();
  await card
    .getByRole('listitem')
    .filter({ hasText: 'emergency cash' })
    .getByRole('button', { name: 'Not right' })
    .click();
  await page.getByTestId(T.reviewConfirmAll).click();
  await expect(card).toHaveCount(0);
  await say('Our emergency savings are $12,000.');
  return { send, say, replies: () => replies };
}

const runway = async (page: Page) => {
  await show(page, 'Picture');
  return page.getByTestId(T.safetyRunway).first();
};

test('a pending $12,000 corrected to $15,000: one note, then Safety and chat agree', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const { say } = await setUp(page);
  const reply = await say('Actually, it’s $15,000.');
  await expect(reply).toContainText(
    'I noted $15,000 for emergency cash in place of your earlier note of $12,000.',
  );
  await show(page, 'Chat');
  const card = page.getByTestId(T.reviewCard);
  await expect(card.getByRole('heading')).toHaveText('I noted 1 thing');
  await expect(page.getByTestId(T.replacedNote)).toHaveText(
    'emergency cash: $12,000 → $15,000. Replaces your earlier note; awaiting your confirmation.',
  );
  // Before Looks right the cover is preliminary, from the current note only: $15,000 / $5,000.
  await expect(await runway(page)).toHaveText(/^3(\.0)?$/);
  await show(page, 'Chat');
  await page.getByTestId(T.reviewConfirmAll).click();
  await expect(card).toHaveCount(0);
  await expect(await runway(page)).toHaveText(/^3(\.0)?$/);
  await expect(await say('How many months does our emergency cash cover?')).toContainText(
    /\b3(\.0)? months\b/,
  );
});

test('a late reply never overrides a value typed in the form meanwhile', async ({ page }) => {
  test.setTimeout(60_000);
  let release!: () => void;
  const until = new Promise<void>((r) => (release = r));
  let hit!: () => void;
  const reached = new Promise<void>((r) => (hit = r));
  const { send, replies } = await setUp(page, { text: '$15,000', until, hit });

  await send('Actually, it’s $15,000.');
  await reached;
  // Meanwhile the person types $14,000 into the form.
  await show(page, 'Chat');
  await page.getByText('Enter quick numbers instead').click();
  await page
    .locator(`[data-testid="${T.quickNumbersField}"][data-field="emergencySavings"]`)
    .fill('14000');
  await page.getByTestId(T.quickNumbersSave).click();
  await expect(await runway(page)).toHaveText('2.8');

  release();
  await show(page, 'Chat');
  await expect(page.getByTestId(T.advisorBubble)).toHaveCount(replies());
  // The reply says what actually happened, once, and never that $15,000 was noted (Codex PR #58).
  const reply = page.getByTestId(T.advisorBubble).last();
  await expect(reply).toContainText(
    'Your information changed while I was responding, so I didn’t apply the earlier $15,000 correction. Your newer entry remains in place.',
  );
  await expect(reply).not.toContainText('I noted');
  await expect(reply).not.toContainText('confirm it');
  await expect(page.getByText(/changed while/)).toHaveCount(1);
  // The older $15,000 is not offered, and the typed $14,000 stays: $14,000 / $5,000.
  await expect(page.getByTestId(T.reviewCard)).toHaveCount(0);
  await expect(await runway(page)).toHaveText('2.8');
});
