import { expect, expectSaved, test, type Page } from './fixtures/test';
import { GOLDEN_SCRIPT, scriptedTurn } from '../src/lib/advisor/script';
import { TEST_IDS as T } from '../src/lib/testids';

/** Conversation-first refinement: a minimal landing, views that appear when useful, a stable triangle. */
async function show(page: Page, name: 'Chat' | 'Picture' | 'Plan') {
  const tab = page.getByRole('tab', { name, exact: true });
  if (await tab.isVisible()) await tab.click();
}

/**
 * Every label in the triangle stays inside its shape and clear of every other label. SVG text
 * never wraps, so this is checked from rendered boxes, in the diagram's own coordinates.
 */
async function expectTriangleReadable(page: Page) {
  const svg = page.locator('svg[aria-label^="Monthly income flows"]');
  await expect(svg).toBeVisible();
  const boxes = await svg.evaluate((el) =>
    [...el.querySelectorAll('text')]
      .filter((t) => (t.textContent ?? '').trim())
      .map((t) => {
        const b = (t as SVGTextElement).getBBox();
        return { text: t.textContent!.trim(), x: b.x, y: b.y, w: b.width, h: b.height };
      }),
  );
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const [a, b] = [boxes[i], boxes[j]];
      const overlap =
        a.x < b.x + b.w - 1 && b.x < a.x + a.w - 1 && a.y < b.y + b.h - 1 && b.y < a.y + a.h - 1;
      expect(overlap, `"${a.text}" overlaps "${b.text}"`).toBe(false);
    }
  // Each layer's detail line stays inside its shape: the shape's edges at the top of the glyphs,
  // where a trapezoid (or the Today triangle) is narrowest for that line.
  const details = await svg.evaluate((el) =>
    [...el.querySelectorAll('g[role="button"]')].map((g) => {
      const t = g.querySelectorAll('text')[1] as SVGTextElement;
      const b = t.getBBox();
      return { left: b.x, right: b.x + b.width };
    }),
  );
  const inner = [
    [272, 368],
    [227, 413],
    [164, 476],
  ];
  details.forEach((d, i) => {
    expect(d.left).toBeGreaterThanOrEqual(inner[i][0] - 1);
    expect(d.right).toBeLessThanOrEqual(inner[i][1] + 1);
  });
  for (const b of boxes) {
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.x + b.w).toBeLessThanOrEqual(641);
  }
}

test('the landing is one question, one input and three suggestions', async ({ page }) => {
  await page.goto('/');
  const landing = page.locator('section[aria-labelledby="landing-title"]');
  await expect(
    page.getByRole('heading', { name: 'What would you like your money to help you accomplish?' }),
  ).toBeVisible();
  await expect(page.getByTestId(T.landingInput)).toBeVisible();
  const prompts = landing.getByRole('group', { name: 'Suggested goals' }).getByRole('button');
  await expect(prompts).toHaveCount(3);
  for (const [i, name] of [
    'Buy a home',
    'Build emergency savings',
    'Plan for retirement',
  ].entries())
    await expect(prompts.nth(i)).toHaveAccessibleName(name);
  // No dashboard before there is anything to show, and starting still needs the fictional box.
  await expect(page.locator('svg[aria-label^="Monthly income flows"]')).toHaveCount(0);
  await expect(page.getByRole('tab')).toHaveCount(0);
  await expect(page.getByTestId(T.startWithGoal)).toBeDisabled();
  const words = (await landing.innerText()).split(/\s+/).filter(Boolean).length;
  // Three short goal cards included; the landing stays a question, not a page of copy.
  expect(words).toBeLessThan(80);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
});

test('the first message starts the conversation; views appear as they become useful', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByRole('button', { name: 'Buy a home' }).click();
  await expect(page.getByTestId(T.landingInput)).toHaveValue(
    'We want to buy a home in about three years',
  );
  await page.getByTestId(T.startWithGoal).click();

  // The message is sent as typed; the reply is the scripted home opener, with nothing invented.
  // (One request only: the server's per-minute limit is shared by the whole suite.)
  await show(page, 'Chat');
  await expect(page.getByRole('log')).toContainText('We want to buy a home in about three years');
  const reply = page.getByTestId(T.advisorBubble).last();
  await expect(reply).toContainText('A home in about three years');
  // PR #65: one question, take-home pay; never a household-profile question first.
  await expect(reply).toContainText('take home each month, after tax?');
  await expect(reply).not.toContainText(/who shares|relies on|kids|married/i);
  expect(((await reply.textContent()) ?? '').match(/\?/g)).toHaveLength(1);
  await expect(page.getByTestId(T.modeBadge).last()).toHaveText('Scripted demo advisor');
  const card = page.getByTestId(T.reviewCard);
  await expect(card).toContainText('Home');
  await expect(card).not.toContainText('$');

  // A goal brings the Picture (goals only, no empty triangle); no plan before any choice exists.
  await show(page, 'Picture');
  await expect(page.locator('#pane-picture')).toBeVisible();
  await expect(page.getByTestId(T.pictureWaiting)).toBeVisible();
  await expect(page.locator('svg[aria-label^="Monthly income flows"]')).toHaveCount(0);
  await expect(page.locator('#pane-plan')).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Plan', exact: true })).toHaveCount(0);
});

test('the triangle stays readable as it fills in, on every width, with reduced motion', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByTestId(T.startWithNumbers).click();
  const field = (f: string) =>
    page.locator(`[data-testid="${T.quickNumbersField}"][data-field="${f}"]`);

  // First number only: every other layer is still waiting, the moment the overlap appeared.
  await field('takeHomeIncome').fill('8500');
  await page.getByTestId(T.quickNumbersSave).click();
  await show(page, 'Picture');
  await expectTriangleReadable(page);
  await expect(page.getByRole('button', { name: /^Safety: Needs/ })).toBeVisible();

  // Partly filled (preliminary Today), then complete.
  await show(page, 'Chat');
  for (const [f, v] of [
    ['essentialSpending', '4000'],
    ['committedSpending', '500'],
    ['diningEntertainmentSpending', '1000'],
    ['emergencySavings', '12000'],
  ])
    await field(f).fill(v);
  await page.getByTestId(T.quickNumbersSave).click();
  await show(page, 'Picture');
  await expectTriangleReadable(page);

  await show(page, 'Chat');
  await field('discretionaryTravelSpending').fill('700');
  await field('eligibleInvestments').fill('90000');
  await field('savingsContribution').fill('1500');
  await page.getByTestId(T.quickNumbersSave).click();
  await show(page, 'Picture');
  await expect(page.getByTestId(T.todayRoom).first()).toHaveText('$2,300');
  await expectTriangleReadable(page);
  // Nothing in the triangle animates, so there is no in-between state to collide.
  const moving = await page.locator('svg[aria-label^="Monthly income flows"] *').evaluateAll(
    (els) =>
      els.filter((e) => {
        const s = getComputedStyle(e);
        return s.animationName !== 'none' || parseFloat(s.transitionDuration) > 0;
      }).length,
  );
  expect(moving).toBe(0);
});

test('the demo household shows every view, with a readable triangle', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByTestId(T.loadDemoHousehold).click();
  await show(page, 'Picture');
  await expectTriangleReadable(page);
  await show(page, 'Plan');
  await expect(page.getByTestId(T.compareOpen)).toBeVisible();
});

test('Codex PR #40 P1: a deficit from quick numbers alone keeps Plan reachable, after reload too', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByTestId(T.startWithNumbers).click();
  for (const [f, v] of [
    ['takeHomeIncome', '3000'],
    ['essentialSpending', '4000'],
    ['committedSpending', '0'],
    ['diningEntertainmentSpending', '0'],
    ['discretionaryTravelSpending', '0'],
  ])
    await page.locator(`[data-testid="${T.quickNumbersField}"][data-field="${f}"]`).fill(v);
  await page.getByTestId(T.quickNumbersSave).click();

  // No goal and no comparison: the warning's lasting home is still reachable.
  const warning = page.getByRole('list', { name: 'What we noticed' });
  for (const pass of ['saved', 'reloaded']) {
    await show(page, 'Plan');
    await expect(page.locator('#pane-plan'), pass).toBeVisible();
    await expect(warning).toContainText('Act now');
    await expect(warning).toContainText('$1,000 a month above income');
    if (pass === 'saved') {
      await expectSaved(page);
      await page.reload();
      await expectSaved(page); // loaded from the account before the tabs exist
    }
  }
});

test('Codex PR #40 P2: "Let\'s go with C." reveals Plan even when no plan can be built yet', async ({
  page,
}) => {
  // The scripted advisor, answered in the test so the suite's shared rate limit is untouched.
  await page.route('**/api/advisor', async (route) => {
    const { message, turnId } = route.request().postDataJSON();
    await route.fulfill({ json: scriptedTurn(message, turnId) });
  });
  const send = async (text: string, replies: number) => {
    await show(page, 'Chat');
    await page.getByTestId(T.chatInput).fill(text);
    await page.getByTestId(T.chatSend).click();
    await expect(page.getByTestId(T.advisorBubble)).toHaveCount(replies);
  };
  const confirmAll = async () => {
    await show(page, 'Chat');
    await page.getByTestId(T.reviewConfirmAll).click();
    await expect(page.getByTestId(T.reviewCard)).toHaveCount(0);
  };
  const step = (id: string) => GOLDEN_SCRIPT.find((s) => s.id === id)!.message;

  await page.goto('/');
  await page.getByTestId(T.fictionalConsent).check();
  await page.getByTestId(T.landingInput).fill(step('goal'));
  await page.getByTestId(T.startWithGoal).click();
  await expect(page.getByTestId(T.advisorBubble)).toHaveCount(2);
  await confirmAll();
  await send(step('home'), 3);
  await confirmAll();
  // A complete home goal, but no cash flow: every scenario is blocked and Plan is not shown yet.
  await expect(page.locator('#pane-plan')).toHaveCount(0);

  await send(step('choose'), 4);
  const plan = page.locator('#pane-plan');
  await expect(plan).toBeVisible();
  await expect(plan).toContainText('Needs:');
  await expect(page.getByTestId(T.planAction)).toHaveCount(0);
});
