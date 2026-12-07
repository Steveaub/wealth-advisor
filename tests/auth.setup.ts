import { test as setup } from '@playwright/test';
import { createConfirmedUser, expectCookiePolicy, signInThroughUi } from './fixtures/auth';

/** One fictional confirmed user, signed in through the real login page, for the journeys. */
setup('sign in a fictional test user', async ({ page, context }) => {
  const { email, password } = await createConfirmedUser('journeys');
  await signInThroughUi(page, email, password);
  await expectCookiePolicy(context);
  await context.storageState({ path: 'tests/.auth/user.json' });
});
