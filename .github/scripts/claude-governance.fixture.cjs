// Test fixture: a GitHub API view of a default branch that satisfies the governance
// policy, shaped like real responses from the rules, contents, codeowners/errors and
// rulesets endpoints. Shared by the governance and preflight tests.
const fs = require('node:fs');
const path = require('node:path');

const CODEOWNERS = fs.readFileSync(path.join(__dirname, '..', 'CODEOWNERS'), 'utf8');

function compliantRules(rulesetId = 101) {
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
          { context: 'automation-tests', integration_id: 15368 },
          { context: 'startup-isolation', integration_id: 15368 },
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
    rulesets: { 101: { id: 101, current_user_can_bypass: 'never' } },
  };
}

// Octokit-style `request` that serves a governance state; `null` values answer 404.
function governanceRequest(state) {
  const notFound = () => Promise.reject(Object.assign(new Error('Not Found'), { status: 404 }));
  return async (route, params) => {
    if (route.includes('/rules/branches/')) return { data: state.rules };
    if (route.includes('/contents/')) {
      return state.codeowners === null ? notFound() : { data: { content: Buffer.from(state.codeowners).toString('base64') } };
    }
    if (route.includes('/codeowners/errors')) return state.codeowners === null ? notFound() : { data: { errors: state.codeownersErrors } };
    if (route.includes('/rulesets/')) return state.rulesets[params.ruleset_id] ? { data: state.rulesets[params.ruleset_id] } : notFound();
    throw new Error(`unexpected route ${route}`);
  };
}

module.exports = { compliantState, compliantRules, governanceRequest, CODEOWNERS };
