// Run: node --test .github/scripts/claude-governance.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluate, governanceErrors, ownersFor, MUST_BE_CODE_OWNED } = require('./claude-governance.cjs');
const { compliantState, governanceRequest, CODEOWNERS } = require('./claude-governance.fixture.cjs');

const view = (state) => ({ branch: 'main', ...state, rulesets: Object.values(state.rulesets) });
const errorsFor = (mutate) => {
  const s = compliantState();
  mutate(s);
  return evaluate(view(s)).errors;
};
const prParams = (s) => s.rules.find((r) => r.type === 'pull_request').parameters;
const checks = (s) => s.rules.find((r) => r.type === 'required_status_checks').parameters.required_status_checks;

test('a compliant default branch passes, with no founder-only rule required', () => {
  const s = compliantState();
  assert.deepEqual(evaluate(view(s)).errors, []);
  assert.ok(!s.rules.some((r) => r.type === 'update'), 'Restrict updates is not part of the policy');
  assert.equal(prParams(s).required_approving_review_count, 0, 'routine PRs need no approval');
});

test('missing protections fail closed', () => {
  for (const type of ['deletion', 'non_fast_forward', 'pull_request', 'required_status_checks']) {
    const errs = errorsFor((s) => (s.rules = s.rules.filter((r) => r.type !== type)));
    assert.ok(errs.length, type);
  }
  assert.ok(errorsFor((s) => (s.rules = [])).length >= 4, 'unprotected branch');
});

test('weakened pull request rule fails', () => {
  assert.match(errorsFor((s) => (prParams(s).require_code_owner_review = false)).join(), /Code Owners/);
  assert.match(errorsFor((s) => (prParams(s).dismiss_stale_reviews_on_push = false)).join(), /stale/);
});

test('required checks must exist and be pinned to GitHub Actions', () => {
  assert.match(errorsFor((s) => checks(s).splice(0, 1)).join(), /automation-tests/);
  assert.match(errorsFor((s) => delete checks(s)[1].integration_id).join(), /pinned/);
  // A same-named status posted by any other app or token must not satisfy the gate.
  assert.match(errorsFor((s) => (checks(s)[0].integration_id = 999)).join(), /pinned/);
});

test('CODEOWNERS must exist, be valid and cover the sensitive paths', () => {
  assert.match(errorsFor((s) => (s.codeowners = null)).join(), /CODEOWNERS is missing/);
  assert.match(errorsFor((s) => (s.codeownersErrors = [{ kind: 'Unknown owner', line: 3 }])).join(), /error/);
  assert.match(errorsFor((s) => (s.codeowners = s.codeowners.replace(/^\/\.github\/.*$/m, ''))).join(), /\.github\/workflows/);
  // A later catch-all rule with no owners removes ownership (last match wins).
  assert.match(errorsFor((s) => (s.codeowners += '\n/.github/workflows/\n')).join(), /claude-run\.yml/);
});

test('automation bypass fails; human bypass is reported for the founder decision', () => {
  assert.match(errorsFor((s) => (s.rulesets[101].current_user_can_bypass = 'always')).join(), /bypassed/);
  assert.match(errorsFor((s) => (s.rulesets[101].bypass_actors = [{ actor_type: 'Integration', actor_id: 15368, bypass_mode: 'always' }])).join(), /app or deploy key/);
  assert.match(errorsFor((s) => (s.rulesets[101].bypass_actors = [{ actor_type: 'DeployKey', bypass_mode: 'always' }])).join(), /deploy key/);
  const s = compliantState();
  s.rulesets[101].bypass_actors = [{ actor_type: 'RepositoryRole', actor_id: 5, bypass_mode: 'pull_request' }];
  const r = evaluate(view(s));
  assert.deepEqual(r.errors, []);
  assert.match(r.notices.join(), /RepositoryRole/);
});

test('the shipped CODEOWNERS owns every sensitive sample path and leaves routine paths unowned', () => {
  for (const f of MUST_BE_CODE_OWNED) assert.deepEqual(ownersFor(CODEOWNERS, f), ['@Steveaub'], f);
  for (const f of ['src/components/plan-view.tsx', 'README.md', 'docs/SPRINT_BACKLOG.md', 'src/app/page.tsx']) {
    assert.deepEqual(ownersFor(CODEOWNERS, f), [], f);
  }
});

test('collect reads the live API shapes (rules, CODEOWNERS, errors, rulesets)', async () => {
  const s = compliantState();
  const ok = await governanceErrors({ request: governanceRequest(s) }, { owner: 'o', repo: 'r', branch: 'main' });
  assert.deepEqual(ok.errors, []);
  s.codeowners = null;
  const missing = await governanceErrors({ request: governanceRequest(s) }, { owner: 'o', repo: 'r', branch: 'main' });
  assert.match(missing.errors.join(), /CODEOWNERS is missing/);
});
