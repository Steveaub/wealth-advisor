// Test fixture: a GitHub API view of a default branch that satisfies the governance
// policy, shaped like real responses from the rules, contents, codeowners/errors and
// rulesets endpoints. Shared by the governance, preflight and publisher tests.
//
// The policy has no trusted check producer yet (decision E), so tests evaluate with
// TEST_POLICY, a stand-in producer app id. Real runs use the module default (null).
const fs = require('node:fs');
const path = require('node:path');

const CODEOWNERS = fs.readFileSync(path.join(__dirname, '..', 'CODEOWNERS'), 'utf8');
const TRUSTED_TEST_APP_ID = 424242;
const TEST_POLICY = Object.freeze({ trustedCheckAppId: TRUSTED_TEST_APP_ID });
const WORKFLOW_BLOB = 'f'.repeat(40);

function compliantRules(rulesetId = 101, appId = TRUSTED_TEST_APP_ID) {
  const src = { ruleset_source_type: 'Repository', ruleset_source: 'Steveaub/wealth-advisor', ruleset_id: rulesetId };
  return [
    { type: 'deletion', ...src },
    { type: 'non_fast_forward', ...src },
    {
      type: 'pull_request',
      parameters: {
        required_approving_review_count: 0,
        dismiss_stale_reviews_on_push: true,
        require_code_owner_review: true,
        require_last_push_approval: false,
        required_review_thread_resolution: true,
        allowed_merge_methods: ['merge', 'squash', 'rebase'],
      },
      ...src,
    },
    {
      type: 'required_status_checks',
      parameters: {
        strict_required_status_checks_policy: false,
        required_status_checks: [
          { context: 'automation-tests', integration_id: appId },
          { context: 'startup-isolation', integration_id: appId },
        ],
      },
      ...src,
    },
  ];
}

function compliantState() {
  return {
    rules: compliantRules(),
    codeowners: CODEOWNERS,
    codeownersErrors: [],
    rulesets: { 101: { id: 101, enforcement: 'active', current_user_can_bypass: 'never', bypass_actors: [] } },
    // Blob of .github/workflows/automation-checks.yml per ref; null = absent.
    workflowBlobs: { main: WORKFLOW_BLOB, default: WORKFLOW_BLOB },
    // Per-route failure injection: { rules|codeowners|codeownersErrors|ruleset|workflow: {status, message} }
    fail: {},
  };
}

const httpError = (status, message) => Object.assign(new Error(message), { status });

// Octokit-style `request` that serves a governance state.
function governanceRequest(state) {
  const fail = (key) => {
    const f = state.fail[key];
    return f ? Promise.reject(httpError(f.status, f.message || `HTTP ${f.status}`)) : null;
  };
  return async (route, params) => {
    if (route.includes('/rules/branches/')) return fail('rules') || { data: state.rules };
    if (route.includes('/contents/') && params.path === '.github/CODEOWNERS') {
      if (state.fail.codeowners) return fail('codeowners');
      if (state.codeowners === null) return Promise.reject(httpError(404, 'Not Found'));
      return { data: { content: Buffer.from(state.codeowners).toString('base64'), encoding: 'base64' } };
    }
    if (route.includes('/contents/')) {
      if (state.fail.workflow && (!state.fail.workflow.ref || state.fail.workflow.ref === params.ref)) return fail('workflow');
      const blob = params.ref in state.workflowBlobs ? state.workflowBlobs[params.ref] : state.workflowBlobs.default;
      return blob ? { data: { sha: blob, path: params.path } } : Promise.reject(httpError(404, 'Not Found'));
    }
    if (route.includes('/codeowners/errors')) return fail('codeownersErrors') || { data: { errors: state.codeownersErrors } };
    if (route.includes('/rulesets/')) {
      if (state.fail.ruleset) return fail('ruleset');
      const rs = state.rulesets[params.ruleset_id];
      return rs ? { data: rs } : Promise.reject(httpError(404, 'Not Found'));
    }
    throw new Error(`unexpected route ${route}`);
  };
}

module.exports = { compliantState, compliantRules, governanceRequest, CODEOWNERS, TEST_POLICY, TRUSTED_TEST_APP_ID, WORKFLOW_BLOB };
