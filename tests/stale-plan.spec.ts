import { expect, test, type Page } from '@playwright/test';
import { GOLDEN_SCRIPT, scriptedTurn } from '../src/lib/advisor/script';
import { TEST_IDS as T } from '../src/lib/testids';

/**
 * PR #63, in the browser: the advisor's "go with A" reply is held while the person changes their
 * income in Quick numbers. Figures worked by hand: $6,200 monthly spending; take-home $8,500
 * leaves $2,300 to save, $6,200 leaves $0; option A sets aside the planned $1,500 a month.
 */
const CHOOSE_A = "Let's go with option A.";
// Four discovery messages before the held one; phones take longer.
test.describe.configure({ timeout: 90_000 });

async function show(page: Page, name: 'Chat' | 'Picture' | 'Plan') {
  const tab = page.getByRole('tab', { name, exact: true });
  if (await tab.isVisible()) await tab.click();
}

/** The scripted advisor, answered in the test; the reply to "go with A" waits for release(). */
async function heldAdvisor(page: Page) {
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  let markHeld!: () => void;
  const held = new Promise<void>((r) => (markHeld = r));
  await page.route('**/api/advisor', async (route) => {
    const body = route.request().postDataJSON();
    if (body.message !== CHOOSE_A)
      return route.fulfill({ json: scriptedTurn(body.message, body.turnId) });
    markHeld();
    await released;
    const turn = scriptedTurn("Let's go with C.", body.turnId)!;
    await route.fulfill({
      json: {
        ...turn,
        reply: 'Here is a plan for A. Nothing starts until you accept each step.',
        intents: [{ type: 'propose_actions', scenarioId: 'A' }],
      },
    });
  });
  return { held, release };
}

async function send(page: Page, text: string) {
  await show(page, 'Chat');
  const before = await page.getByTestId(T.advisorBubble).count();
  await page.getByTestId(T.chatInput).fill(text);
  await page.getByTestId(T.chatSend).click();
  return before;
}

async function discovery(page: Page) {
  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByTestId(T.startWithGoal).click();
  for (const id of ['goal', 'cashflow', 'balances', 'home']) {
    const before = await send(page, GOLDEN_SCRIPT.find((s) => s.id === id)!.message);
    await expect(page.getByTestId(T.advisorBubble)).toHaveCount(before + 1);
    await show(page, 'Chat');
    await page.getByTestId(T.reviewConfirmAll).click();
    await expect(page.getByTestId(T.reviewCard)).toHaveCount(0);
  }
  await show(page, 'Picture');
  await expect(page.getByTestId(T.todayRoom).first()).toHaveText('$2,300');
}

/** The chat's own message line (Next.js adds a separate route announcer with role alert). */
const chatAlert = (page: Page) => page.locator('#pane-chat form [role="alert"]');

const stepA = (page: Page) =>
  page.locator(`[data-testid="${T.planAction}"][data-action="A:reserve"]`);

test('a reply held while income drops to $6,200 never offers the $1,500 plan', async ({ page }) => {
  const advisor = await heldAdvisor(page);
  await discovery(page);
  const before = await send(page, CHOOSE_A);
  await advisor.held;

  // While the advisor is still replying, the person saves a new take-home pay.
  await page.getByText('Enter quick numbers instead').click();
  await page
    .locator(`[data-testid="${T.quickNumbersField}"][data-field="takeHomeIncome"]`)
    .fill('6200');
  await page.getByTestId(T.quickNumbersSave).last().click();
  await show(page, 'Picture');
  await expect(page.getByTestId(T.todayRoom).first()).toHaveText('$0');

  advisor.release();
  await show(page, 'Chat');
  await expect(page.getByTestId(T.advisorBubble)).toHaveCount(before + 1);

  // Plan shows today's options; option A's $1,500 steps were never proposed.
  await show(page, 'Plan');
  await expect(page.getByTestId(T.planAction)).toHaveCount(0);
  await expect(stepA(page)).toHaveCount(0);

  // Chat says why, and does not claim a plan was made.
  await show(page, 'Chat');
  const reply = page.getByTestId(T.advisorBubble).last();
  await expect(reply).toContainText('Your numbers changed while the advisor was replying');
  await expect(reply).toContainText('was not added to your plan');
  await expect(reply).not.toContainText('Here is a plan for A');
  await expect(chatAlert(page)).toHaveCount(0);
  // The confirmed $6,200 is untouched.
  await show(page, 'Picture');
  await expect(page.getByTestId(T.todayRoom).first()).toHaveText('$0');
});

test('a held reply with unchanged numbers proposes A, and Accept works', async ({ page }) => {
  const advisor = await heldAdvisor(page);
  await discovery(page);
  const before = await send(page, CHOOSE_A);
  await advisor.held;
  advisor.release();
  await expect(page.getByTestId(T.advisorBubble)).toHaveCount(before + 1);
  await show(page, 'Plan');
  await expect(stepA(page)).toContainText('Set aside $1,500 a month');
  await stepA(page).getByTestId(T.actionAccept).click();
  await expect(stepA(page).getByTestId(T.actionStatus)).toHaveText('Accepted — not started');
});
