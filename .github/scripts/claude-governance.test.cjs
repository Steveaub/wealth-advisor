// Run: node --test .github/scripts/claude-governance.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  evaluate,
  governanceErrors,
  requiredWorkflowProblem,
  ownersFor,
  MUST_BE_CODE_OWNED,
  TRUSTED_CHECK_APP_ID,
  GITHUB_ACTIONS_APP_ID,
} = require('./claude-governance.cjs');
const { compliantState, compliantRules, governanceRequest, CODEOWNERS, TEST_POLICY, TRUSTED_TEST_APP_ID } = require('./claude-governance.fixture.cjs');

const view = (state) => ({ branch: 'main', ...state, rulesets: Object.values(state.rulesets), unavailable: [] });
const resultFor = (mutate, policy = TEST_POLICY) => {
  const s = compliantState();
  mutate(s);
  return evaluate(view(s), policy);
};
const errorsFor = (mutate, policy) => resultFor(mutate, policy).errors;
const live = async (mutate, policy = TEST_POLICY) => {
  const s = compliantState();
  mutate(s);
  return governanceErrors({ request: governanceRequest(s) }, { owner: 'o', repo: 'r', branch: 'main' }, policy);
};
const prParams = (s) => s.rules.find((r) => r.type === 'pull_request').parameters;
const checks = (s) => s.rules.find((r) => r.type === 'required_status_checks').parameters.required_status_checks;

test('a compliant default branch is READY under a trusted check producer, with no founder-only rule', () => {
  const s = compliantState();
  const r = evaluate(view(s), TEST_POLICY);
  assert.deepEqual([r.ready, r.errors, r.unresolved], [true, [], []]);
  assert.ok(!s.rules.some((x) => x.type === 'update'), 'Restrict updates is not part of the policy');
  assert.equal(prParams(s).required_approving_review_count, 0, 'routine PRs need no approval');
});

// --- Finding 1 (High): same-name checks from an unauthorized workflow --------------
test('F1: checks pinned only to GitHub Actions are never accepted', () => {
  // Any workflow on any branch with checks:write reports as GitHub Actions (15368) and can
  // create check runs named automation-tests / startup-isolation on another PR's head.
  const forgeable = (s) => (s.rules = compliantRules(101, GITHUB_ACTIONS_APP_ID));
  assert.match(errorsFor(forgeable).join(), /must be pinned to the trusted check producer/);
  assert.equal(TRUSTED_CHECK_APP_ID, null, 'no trusted producer is configured until decision E');
  const r = resultFor(forgeable, {}); // the shipped default policy
  assert.equal(r.ready, false);
  assert.match(r.errors.join(), /any workflow on any branch/);
});

test('F1: with the shipped policy (no trusted producer) nothing is READY', () => {
  const r = evaluate(view(compliantState()));
  assert.equal(r.ready, false);
  assert.match(r.errors.join(), /no trusted producer/);
});

test('F1: a same-named check from a different app than the trusted producer fails', () => {
  assert.match(errorsFor((s) => (checks(s)[0].integration_id = 999)).join(), /trusted check producer/);
  assert.match(errorsFor((s) => delete checks(s)[1].integration_id).join(), /trusted check producer/);
  assert.equal(TRUSTED_TEST_APP_ID, TEST_POLICY.trustedCheckAppId);
});

// --- Configuration failures ------------------------------------------------------------
test('missing protections fail closed', () => {
  for (const type of ['deletion', 'non_fast_forward', 'pull_request', 'required_status_checks']) {
    assert.ok(errorsFor((s) => (s.rules = s.rules.filter((r) => r.type !== type))).length, type);
  }
  assert.ok(errorsFor((s) => (s.rules = [])).length >= 4, 'unprotected branch');
});

test('weakened pull request rule fails', () => {
  assert.match(errorsFor((s) => (prParams(s).require_code_owner_review = false)).join(), /Code Owners/);
  assert.match(errorsFor((s) => (prParams(s).dismiss_stale_reviews_on_push = false)).join(), /stale/);
  assert.match(errorsFor((s) => checks(s).splice(0, 1)).join(), /automation-tests/);
});

test('CODEOWNERS must exist, be valid and cover the sensitive paths', () => {
  assert.match(errorsFor((s) => (s.codeowners = null)).join(), /CODEOWNERS is missing/);
  assert.match(errorsFor((s) => (s.codeownersErrors = [{ kind: 'Unknown owner', line: 3 }])).join(), /error/);
  assert.match(errorsFor((s) => (s.codeowners = s.codeowners.replace(/^\/\.github\/.*$/m, ''))).join(), /\.github\/workflows/);
  assert.match(errorsFor((s) => (s.codeowners += '\n/.github/workflows/\n')).join(), /claude-run\.yml/);
});

test('bypass and enforcement: automation bypass fails, human bypass is reported, inactive fails', () => {
  assert.match(errorsFor((s) => (s.rulesets[101].current_user_can_bypass = 'always')).join(), /bypassed/);
  assert.match(errorsFor((s) => (s.rulesets[101].bypass_actors = [{ actor_type: 'Integration', actor_id: 15368, bypass_mode: 'always' }])).join(), /app or deploy key/);
  assert.match(errorsFor((s) => (s.rulesets[101].bypass_actors = [{ actor_type: 'DeployKey', bypass_mode: 'always' }])).join(), /deploy key/);
  assert.match(errorsFor((s) => (s.rulesets[101].enforcement = 'evaluate')).join(), /not active/);
  const r = resultFor((s) => (s.rulesets[101].bypass_actors = [{ actor_type: 'RepositoryRole', actor_id: 5, bypass_mode: 'pull_request' }]));
  assert.equal(r.ready, true);
  assert.match(r.notices.join(), /RepositoryRole/);
});

// --- Finding 2 (Medium): missing or inaccessible evidence is never compliance ----------
test('F2: a referenced ruleset that returns 404 is unresolved, not dropped', async () => {
  const r = await live((s) => (s.fail.ruleset = { status: 404 }));
  assert.equal(r.ready, false);
  assert.match(r.unresolved.join(), /ruleset 101 unavailable \(404\)/);
});

test('F2: a ruleset that is referenced but absent from the evidence is unresolved', () => {
  const r = resultFor((s) => (s.rulesets = {}));
  assert.equal(r.ready, false);
  assert.match(r.unresolved.join(), /Referenced ruleset 101 was not obtained/);
});

test('F2: CODEOWNERS validation 404, 403 or a malformed body is unresolved', async () => {
  for (const fail of [{ status: 404 }, { status: 403, message: 'Resource not accessible by integration' }]) {
    const r = await live((s) => (s.fail.codeownersErrors = fail));
    assert.equal(r.ready, false, JSON.stringify(fail));
    assert.match(r.unresolved.join(), /CODEOWNERS validation unavailable/);
  }
  const malformed = resultFor((s) => (s.codeownersErrors = undefined));
  assert.equal(malformed.ready, false);
  assert.match(malformed.unresolved.join(), /validation was not obtained/);
});

test('F2: missing configuration is distinguished from unavailable API access', async () => {
  const missing = await live((s) => (s.codeowners = null));
  assert.match(missing.errors.join(), /CODEOWNERS is missing/);
  assert.deepEqual(missing.unresolved, []);
  const denied = await live((s) => (s.fail.codeowners = { status: 403, message: 'Forbidden' }));
  assert.deepEqual(denied.errors.filter((e) => /CODEOWNERS/.test(e)), []);
  assert.match(denied.unresolved.join(), /CODEOWNERS unavailable \(HTTP 403/);
});

test('F2: branch rules 404, 403, 500 or a non-array body are unresolved', async () => {
  for (const fail of [{ status: 404 }, { status: 403 }, { status: 500 }]) {
    const r = await live((s) => (s.fail.rules = fail));
    assert.equal(r.ready, false, JSON.stringify(fail));
    assert.match(r.unresolved.join(), /branch rules unavailable/);
  }
  const odd = await live((s) => (s.rules = { message: 'unexpected' }));
  assert.equal(odd.ready, false);
  assert.match(odd.unresolved.join(), /incomplete/);
});

test('F2: incomplete ruleset evidence is unresolved or qualified, never silently READY', async () => {
  const noBypassField = await live((s) => delete s.rulesets[101].current_user_can_bypass);
  assert.equal(noBypassField.ready, false);
  assert.match(noBypassField.unresolved.join(), /did not report whether this token can bypass/);
  const wrongId = await live((s) => (s.rulesets[101] = { id: 999 }));
  assert.equal(wrongId.ready, false);
  assert.match(wrongId.unresolved.join(), /response was incomplete/);
  const rulesWithoutIds = resultFor((s) => s.rules.forEach((x) => delete x.ruleset_id));
  assert.equal(rulesWithoutIds.ready, false);
  assert.match(rulesWithoutIds.unresolved.join(), /do not identify their rulesets/);
  // Workflow tokens cannot see bypass actors: READY only with an explicit qualification.
  const nonAdmin = await live((s) => delete s.rulesets[101].bypass_actors);
  assert.equal(nonAdmin.ready, true);
  assert.match(nonAdmin.qualifications.join(), /visible only to admins/);
});

// --- Finding 3 (Medium): required-check workflow at the target revision -----------------
test('F3: required workflow must exist at the ref and match the default branch', async () => {
  const ask = async (mutate, ref = 'claude/issue-7-abc') => {
    const s = compliantState();
    mutate(s);
    return requiredWorkflowProblem({ request: governanceRequest(s) }, { owner: 'o', repo: 'r', ref, defaultBranch: 'main' });
  };
  assert.equal(await ask(() => {}), null);
  assert.match(await ask((s) => (s.workflowBlobs['claude/issue-7-abc'] = null)), /does not exist at `claude\/issue-7-abc`/);
  assert.match(await ask((s) => (s.workflowBlobs['claude/issue-7-abc'] = 'a'.repeat(40))), /differs from `main`/);
  assert.match(await ask((s) => (s.workflowBlobs.main = null)), /does not exist at the default branch/);
  assert.match(
    await ask((s) => (s.fail.workflow = { status: 403, message: 'Resource not accessible by integration', ref: 'claude/issue-7-abc' })),
    /could not be read \(HTTP 403: Resource not accessible by integration\)/,
  );
});

test('the shipped CODEOWNERS owns every sensitive sample path and leaves routine paths unowned', () => {
  for (const f of MUST_BE_CODE_OWNED) assert.deepEqual(ownersFor(CODEOWNERS, f), ['@Steveaub'], f);
  for (const f of ['src/components/plan-view.tsx', 'README.md', 'docs/SPRINT_BACKLOG.md', 'src/app/page.tsx']) {
    assert.deepEqual(ownersFor(CODEOWNERS, f), [], f);
  }
});
