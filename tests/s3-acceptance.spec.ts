import { expect, test, type Page } from '@playwright/test';
import { TEST_IDS as T } from '../src/lib/testids';
import { derive } from '../src/lib/state/derive';
import { sameDocument } from '../src/lib/state/profile-document';
import {
  demoJourneyDocuments,
  heavyRealisticDocument,
} from '../src/lib/state/fixtures/representative-documents';
import { emergencyReported, homeReported, retirementReported } from '../src/test/eval/starts';
import {
  createConfirmedUser,
  emailLink,
  fictionalEmail,
  fictionalPassword,
  openEmailLink,
  signInThroughUi,
} from './fixtures/auth';
import { profileApi, seedProfile } from './fixtures/profile';
import { expectSaved } from './fixtures/test';

/**
 * S3.4: S3 acceptance, end to end against the real local stack (docs/AUTH_PERSISTENCE_PLAN.md
 * §8, step 3). The first milestone journey from a real registration, and engine outputs
 * unchanged by a save and load round trip through the API and database. Fictional data only.
 */
test.use({ storageState: { cookies: [], origins: [] } });
test.skip(({ isMobile }) => isMobile, 'desktop only; the journeys cover the phone layout');

async function show(page: Page, name: 'Chat' | 'Plan') {
  const tab = page.getByRole('tab', { name, exact: true });
  if (await tab.isVisible()) await tab.click();
}

async function signOut(page: Page) {
  await page.goto('/account');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(/\/login\?signed_out=local$/);
}

const warning = (page: Page) => page.getByRole('list', { name: 'What we noticed' });

test('milestone: register → sign in → conversation → save → sign out → sign back in → resume', async ({
  page,
}) => {
  // Register and confirm through the real pages and the local mail catcher.
  const email = fictionalEmail('milestone');
  const password = fictionalPassword();
  await page.goto('/register');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password (at least 12 characters)').fill(password);
  await page.getByLabel('Confirm password').fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/check-email$/);
  await openEmailLink(page, await emailLink(email, 'email'));
  await page.getByRole('button', { name: 'Confirm my email' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expectSaved(page); // the new account's empty profile loaded

  // A financial conversation: the person's numbers, a message, and the engine's finding.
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
  const before = await page.getByTestId(T.advisorBubble).count();
  await page.getByTestId(T.chatInput).fill('I want to stop spending more than I earn.');
  await page.getByTestId(T.chatSend).click();
  await expect(page.getByTestId(T.advisorBubble)).toHaveCount(before + 1);
  await show(page, 'Plan');
  await expect(warning(page)).toContainText('$1,000 a month above income');
  await expectSaved(page);
  const saved = await profileApi(page).get();

  // Sign out: nothing of the plan stays on the page.
  await signOut(page);
  await expect(page.getByText('I want to stop spending more than I earn.')).toHaveCount(0);

  // Sign back in: the plan resumes exactly as saved, with the same figures.
  await signInThroughUi(page, email, password);
  await expectSaved(page);
  await expect(page.getByRole('log')).toContainText('I want to stop spending more than I earn.');
  await show(page, 'Plan');
  await expect(warning(page)).toContainText('$1,000 a month above income');
  const resumed = await profileApi(page).get();
  expect(resumed.body).toEqual(saved.body); // same generation, revision and document
});

// Each guided journey's final document, ended as the browser journey ends it (accepted steps and
// reported progress; figures pinned in src/test/final-journey-documents.test.ts), plus the heavy
// realistic document.
const documents = {
  homeFinal: homeReported(),
  emergencyFinal: emergencyReported(),
  retirementFinal: retirementReported(),
  heavyRealistic: heavyRealisticDocument(),
};

for (const [name, doc] of Object.entries(documents))
  test(`engine outputs are identical after a save and load round trip: ${name}`, async ({
    page,
  }) => {
    const user = await createConfirmedUser(`roundtrip-${name}`);
    await signInThroughUi(page, user.email, user.password);
    await seedProfile(page, doc);
    const read = await profileApi(page).get();
    expect(read.status).toBe(200);
    const stored = (read.body as { state: unknown }).state;
    expect(sameDocument(stored, doc)).toBe(true);
    expect(doc.progress.length).toBeGreaterThan(0); // never a checkpoint before any progress
    expect(derive(stored as typeof doc)).toEqual(derive(doc));
  });

test('forged provider facts are refused with a notice and change nothing', async ({ page }) => {
  const user = await createConfirmedUser('forged-provider');
  await signInThroughUi(page, user.email, user.password);
  const plan = demoJourneyDocuments().retirementAccepted;
  await seedProfile(page, plan);
  const before = await profileApi(page).get();
  const { generation, revision } = before.body as { generation: string; revision: number };

  // Well-formed, so it reaches the provider check rather than failing schema validation.
  const forged = {
    ...plan,
    progress: [
      {
        id: 'forged',
        actionId: plan.actions[0].id,
        at: '2026-11-02T12:00:00.000Z',
        kind: 'started',
        provenance: 'provider_verified',
        aheadOfPlan: false,
      },
    ],
  };
  const refused = await profileApi(page).put({ generation, revision, state: forged });
  expect(refused.status).toBe(422);
  expect(refused.body).toMatchObject({
    code: 'provider_facts',
    error: 'Imported or verified account data can’t be saved here.',
    outcome: 'not_committed',
  });

  const after = await profileApi(page).get();
  expect(after.body).toEqual(before.body);
});
