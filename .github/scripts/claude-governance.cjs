// Verifies the GitHub governance the Claude automation relies on (docs/AI_WORKFLOW.md
// → Governance). Used by preflight (fails closed) and as a CLI:
//
//   node .github/scripts/claude-governance.cjs <owner/repo> [branch] [--report-only]
//
// The CLI calls `gh api` with the caller's credentials. Run by an admin, it also
// sees ruleset bypass actors, which workflow tokens cannot.

// Job names in automation-checks.yml; required on the default branch.
const REQUIRED_CHECKS = Object.freeze(['automation-tests', 'startup-isolation']);
const GITHUB_ACTIONS_APP_ID = 15368;
// Sample files that must have a Code Owner. Approval for them is enforced only when
// the default-branch ruleset requires Code Owner review.
const MUST_BE_CODE_OWNED = Object.freeze([
  '.github/CODEOWNERS',
  '.github/workflows/claude-run.yml',
  '.github/scripts/claude-preflight.cjs',
  '.github/antigravity/review_agent.py',
  'AGENTS.md',
  'CLAUDE.md',
  'docs/AI_WORKFLOW.md',
  'docs/FINANCIAL_RULES.md',
  'src/lib/finance/freedom.ts',
]);
const AUTOMATION_BYPASS_TYPES = new Set(['Integration', 'DeployKey']);

// Minimal CODEOWNERS matcher (gitignore-style, last match wins).
function patternToRegExp(pattern) {
  let p = pattern;
  const anchored = p.startsWith('/') || p.replace(/\/$/, '').includes('/');
  p = p.replace(/^\//, '');
  const dir = p.endsWith('/');
  p = p.replace(/\/$/, '');
  let re = '';
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*' && p[i + 1] === '*') {
      re += '.*';
      i++;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${anchored ? '' : '(?:.*/)?'}${re}${dir ? '/.*' : '(?:/.*)?'}$`);
}

function ownersFor(codeowners, file) {
  let owners = [];
  for (const raw of (codeowners || '').split('\n')) {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) continue;
    const [pattern, ...rest] = line.split(/\s+/);
    if (patternToRegExp(pattern).test(file)) owners = rest;
  }
  return owners;
}

// Pure policy evaluation. Inputs mirror the GitHub API responses.
function evaluate({ branch, rules, codeowners, codeownersErrors, rulesets = [] }) {
  const errors = [];
  const notices = [];
  const byType = (t) => rules.filter((r) => r.type === t);

  if (!byType('deletion').length) errors.push(`\`${branch}\`: ruleset must restrict deletions.`);
  if (!byType('non_fast_forward').length) errors.push(`\`${branch}\`: ruleset must block force pushes.`);

  const pr = byType('pull_request').map((r) => r.parameters || {});
  if (!pr.length) errors.push(`\`${branch}\`: ruleset must require a pull request before merging.`);
  else {
    if (!pr.some((p) => p.require_code_owner_review === true))
      errors.push(`\`${branch}\`: pull request rule must require review from Code Owners.`);
    if (!pr.some((p) => p.dismiss_stale_reviews_on_push === true))
      errors.push(`\`${branch}\`: pull request rule must dismiss stale approvals when new commits are pushed.`);
  }

  const checks = byType('required_status_checks').flatMap((r) => r.parameters?.required_status_checks || []);
  for (const name of REQUIRED_CHECKS) {
    const c = checks.find((x) => x.context === name);
    if (!c) errors.push(`\`${branch}\`: required status check \`${name}\` is missing.`);
    else if (c.integration_id !== GITHUB_ACTIONS_APP_ID)
      errors.push(`\`${branch}\`: required check \`${name}\` must be pinned to the GitHub Actions source.`);
  }

  if (codeowners === null || codeowners === undefined) errors.push(`\`${branch}\`: .github/CODEOWNERS is missing.`);
  else {
    if ((codeownersErrors || []).length) errors.push(`\`${branch}\`: CODEOWNERS has ${codeownersErrors.length} syntax/owner error(s).`);
    const unowned = MUST_BE_CODE_OWNED.filter((f) => !ownersFor(codeowners, f).length);
    if (unowned.length) errors.push(`\`${branch}\`: CODEOWNERS has no owner for ${unowned.map((f) => `\`${f}\``).join(', ')}.`);
  }

  for (const rs of rulesets) {
    if (rs.current_user_can_bypass && rs.current_user_can_bypass !== 'never')
      errors.push(`Ruleset ${rs.id} can be bypassed by the token running this check (${rs.current_user_can_bypass}).`);
    for (const a of rs.bypass_actors || []) {
      if (AUTOMATION_BYPASS_TYPES.has(a.actor_type))
        errors.push(`Ruleset ${rs.id} lets an app or deploy key bypass it (${a.actor_type} ${a.actor_id}).`);
      else notices.push(`Ruleset ${rs.id} bypass: ${a.actor_type} ${a.actor_id ?? ''} (${a.bypass_mode}).`);
    }
    if (!rs.bypass_actors) notices.push(`Ruleset ${rs.id}: bypass actors not visible to this token (admin view needed).`);
  }
  return { errors, notices };
}

// Collects the inputs with a client exposing `request(route, params)` (Octokit-compatible).
async function collect(github, { owner, repo, branch }) {
  const get = (route, params) =>
    github.request(route, { owner, repo, ...params }).then(
      (r) => r.data,
      (e) => {
        if (e.status === 404) return null;
        throw e;
      },
    );
  const rules = (await get('GET /repos/{owner}/{repo}/rules/branches/{branch}', { branch })) || [];
  const file = await get('GET /repos/{owner}/{repo}/contents/{path}', { path: '.github/CODEOWNERS', ref: branch });
  const codeowners = file ? Buffer.from(file.content, 'base64').toString('utf8') : null;
  const errs = codeowners === null ? null : await get('GET /repos/{owner}/{repo}/codeowners/errors', { ref: branch });
  const ids = [...new Set(rules.map((r) => r.ruleset_id).filter(Boolean))];
  const rulesets = [];
  for (const id of ids) {
    const rs = await get('GET /repos/{owner}/{repo}/rulesets/{ruleset_id}', { ruleset_id: id });
    if (rs) rulesets.push(rs);
  }
  return { branch, rules, codeowners, codeownersErrors: errs?.errors || [], rulesets };
}

async function governanceErrors(github, { owner, repo, branch }) {
  return evaluate(await collect(github, { owner, repo, branch }));
}

// `gh api` adapter for the CLI.
function ghClient() {
  const { execFileSync } = require('node:child_process');
  return {
    async request(route, params) {
      const [, path] = route.split(' ');
      const used = new Set();
      let url = path.replace(/\{(\w+)\}/g, (_, k) => (used.add(k), encodeURIComponent(params[k])));
      const query = Object.entries(params).filter(([k]) => !used.has(k));
      if (query.length) url += `?${new URLSearchParams(query)}`;
      try {
        return { data: JSON.parse(execFileSync('gh', ['api', url.replace(/^\//, '')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })) };
      } catch (e) {
        const err = new Error(String(e.stderr || e.message));
        err.status = /HTTP 404/.test(err.message) ? 404 : 500;
        throw err;
      }
    },
  };
}

if (require.main === module) {
  (async () => {
    const [full, branchArg] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
    const reportOnly = process.argv.includes('--report-only');
    const [owner, repo] = (full || '').split('/');
    const gh = ghClient();
    const branch = branchArg || (await gh.request('GET /repos/{owner}/{repo}', { owner, repo })).data.default_branch;
    const { errors, notices } = await governanceErrors(gh, { owner, repo, branch });
    console.log(`Governance check for ${owner}/${repo}@${branch}: ${errors.length ? 'NOT READY' : 'ready'}`);
    for (const e of errors) console.log(`  ✗ ${e}`);
    for (const n of notices) console.log(`  · ${n}`);
    process.exit(errors.length && !reportOnly ? 1 : 0);
  })().catch((e) => {
    console.error(e.message);
    process.exit(2);
  });
}

module.exports = { evaluate, collect, governanceErrors, ownersFor, REQUIRED_CHECKS, GITHUB_ACTIONS_APP_ID, MUST_BE_CODE_OWNED };
