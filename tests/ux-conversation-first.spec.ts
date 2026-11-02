import { expect, test, type Page } from '@playwright/test';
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
  await expect(
    landing.getByRole('group', { name: 'Suggested goals' }).getByRole('button'),
  ).toHaveText(['Buy a home', 'Build emergency savings', 'Plan for retirement']);
  // No dashboard before there is anything to show, and starting still needs the fictional box.
  await expect(page.locator('svg')).toHaveCount(0);
  await expect(page.getByRole('tab')).toHaveCount(0);
  await expect(page.getByTestId(T.startWithGoal)).toBeDisabled();
  const words = (await landing.innerText()).split(/\s+/).filter(Boolean).length;
  expect(words).toBeLessThan(70);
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
  await expect(reply).toContainText('what comes in each month after tax');
  await expect(reply).not.toContainText(/household|kids|married/i);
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
