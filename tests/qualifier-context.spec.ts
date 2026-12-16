import { expect, test } from '@playwright/test';
import { TEST_IDS as T } from '../src/lib/testids';
import { emergencyConfirmed } from '../src/test/eval/starts';
import { accountStateKey } from './fixtures/auth';

for (const [question, message, clarification] of [
  [
    'About how much does your household take home each month, after tax?',
    'Actually my monthly income is $9000. That is before taxes.',
    /take home each month/,
  ],
  [
    'About how much does your household take home each month, after tax?',
    'Actually my monthly take-home income is $9000. That is before taxes.',
    /take home each month/,
  ],
  [
    'How much are your essentials per month?',
    'Our essentials are $500. That is per week.',
    /month/,
  ],
] as const) {
  test(`a follow-up qualifier cannot change confirmed calculations: ${message}`, async ({
    page,
  }) => {
    const app = {
      ...emergencyConfirmed(),
      turns: [{ role: 'advisor' as const, text: question }],
    };
    // This signed-in account's own saved plan (per tab and account since S2).
    const key = await accountStateKey(page.context());
    await page.addInitScript(
      ([k, state]) => {
        sessionStorage.setItem(k, JSON.stringify(state));
      },
      [key, app] as const,
    );
    await page.goto('/');
    await expect(page.getByTestId(T.advisorBubble).last()).toContainText(question);
    const before = await page.getByTestId(T.advisorBubble).count();
    await page.getByTestId(T.chatInput).fill(message);
    await page.getByTestId(T.chatSend).click();
    await expect(page.getByTestId(T.advisorBubble)).toHaveCount(before + 1);
    await expect(page.getByTestId(T.advisorBubble).last()).toContainText(clarification);
    await expect(page.getByTestId(T.reviewConfirmAll)).toHaveCount(0);

    const picture = page.getByRole('tab', { name: 'Picture', exact: true });
    if (await picture.isVisible()) await picture.click();
    await expect(page.getByTestId(T.todayRoom).first()).toContainText('2,300');
    await expect(page.getByTestId(T.safetyRunway).first()).toHaveText('2.4');
  });
}
