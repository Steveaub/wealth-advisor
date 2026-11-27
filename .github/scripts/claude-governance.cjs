// Verifies the GitHub governance the Claude automation relies on (docs/AI_WORKFLOW.md
// → Governance). Used by preflight (fails closed) and as a CLI:
//
//   node .github/scripts/claude-governance.cjs <owner/repo> [branch] [--report-only]
//
// The CLI calls `gh api` with the caller's credentials. Run by an admin, it also
// sees ruleset bypass actors, which workflow tokens cannot.
//
// Results: `errors` = configuration is missing or wrong; `unresolved` = evidence
// could not be obtained or was incomplete. READY requires both to be empty.
// `qualifications` name evidence only an admin can see; they never make a result
// READY on their own and are reported with it.

// Job names in automation-checks.yml; required on the default branch.
const REQUIRED_CHECKS = Object.freeze(['automation-tests', 'startup-isolation']);
const GITHUB_ACTIONS_APP_ID = 15368;
// App whose check runs the ruleset must require. Every workflow on every branch
// reports as GitHub Actions (15368), so a same-named check from any workflow would
// satisfy a 15368 pin (Codex review of b809a44). The founder approved a dedicated
// attester GitHub App (decision E1, docs/AI_WORKFLOW.md); until it is implemented,
// reviewed and verified live, this stays null and governance can never be READY.
const TRUSTED_CHECK_APP_ID = null;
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

// Pure policy evaluation over collected evidence.
function evaluate(evidence, { trustedCheckAppId = TRUSTED_CHECK_APP_ID } = {}) {
  const { branch, rules, codeowners, codeownersErrors, rulesets = [], unavailable = [] } = evidence;
  const errors = [];
  const unresolved = [...unavailable];
  const qualifications = [];
  const notices = [];

  if (!Array.isArray(rules)) {
    unresolved.push(`\`${branch}\`: branch rules were not obtained.`);
  } else {
    const byType = (t) => rules.filter((r) => r && r.type === t);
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
      else if (trustedCheckAppId === null)
        errors.push(
          `\`${branch}\`: required check \`${name}\` has no trusted producer. ` +
            (c.integration_id === GITHUB_ACTIONS_APP_ID
              ? 'It is pinned to GitHub Actions, which any workflow on any branch can report as (decision E).'
              : 'Choose a trusted check producer (decision E).'),
        );
      else if (c.integration_id !== trustedCheckAppId)
        errors.push(`\`${branch}\`: required check \`${name}\` must be pinned to the trusted check producer (app ${trustedCheckAppId}).`);
    }

    const referenced = [...new Set(rules.map((r) => r && r.ruleset_id).filter((id) => id !== undefined && id !== null))];
    if (rules.length && referenced.length === 0) unresolved.push(`\`${branch}\`: branch rules do not identify their rulesets.`);
    for (const id of referenced) {
      const rs = rulesets.find((r) => r && r.id === id);
      if (!rs) {
        if (!unavailable.some((u) => u.includes(`ruleset ${id}`))) unresolved.push(`Referenced ruleset ${id} was not obtained.`);
        continue;
      }
      if (rs.enforcement !== undefined && rs.enforcement !== 'active') errors.push(`Ruleset ${id} is not active (${rs.enforcement}).`);
      if (rs.current_user_can_bypass === undefined) unresolved.push(`Ruleset ${id} did not report whether this token can bypass it.`);
      else if (rs.current_user_can_bypass !== 'never')
        errors.push(`Ruleset ${id} can be bypassed by the token running this check (${rs.current_user_can_bypass}).`);
      if (!Array.isArray(rs.bypass_actors)) {
        qualifications.push(`Ruleset ${id}: bypass actors are visible only to admins; run this check as an admin to verify them.`);
      } else {
        for (const a of rs.bypass_actors) {
          if (AUTOMATION_BYPASS_TYPES.has(a.actor_type))
            errors.push(`Ruleset ${id} lets an app or deploy key bypass it (${a.actor_type} ${a.actor_id}).`);
          else notices.push(`Ruleset ${id} bypass: ${a.actor_type} ${a.actor_id ?? ''} (${a.bypass_mode}).`);
        }
      }
    }
  }

  if (codeowners === null) errors.push(`\`${branch}\`: .github/CODEOWNERS is missing.`);
  else if (typeof codeowners === 'string') {
    if (!Array.isArray(codeownersErrors)) unresolved.push(`\`${branch}\`: CODEOWNERS validation was not obtained.`);
    else if (codeownersErrors.length) errors.push(`\`${branch}\`: CODEOWNERS has ${codeownersErrors.length} syntax/owner error(s).`);
    const unowned = MUST_BE_CODE_OWNED.filter((f) => !ownersFor(codeowners, f).length);
    if (unowned.length) errors.push(`\`${branch}\`: CODEOWNERS has no owner for ${unowned.map((f) => `\`${f}\``).join(', ')}.`);
  } else if (!unavailable.some((u) => u.includes('CODEOWNERS'))) {
    unresolved.push(`\`${branch}\`: CODEOWNERS was not obtained.`);
  }

  const ready = errors.length === 0 && unresolved.length === 0;
  return { ready, errors, unresolved, qualifications, notices };
}

// One API read: ok (data), missing (404) or unavailable (any other failure).
async function read(github, route, params) {
  try {
    return { status: 'ok', data: (await github.request(route, params)).data };
  } catch (e) {
    if (e.status === 404) return { status: 'missing' };
    return { status: 'unavailable', detail: `HTTP ${e.status ?? '?'}: ${String(e.message).slice(0, 160)}` };
  }
}

// Collects evidence with a client exposing `request(route, params)` (Octokit-compatible).
// Never turns a failed read into "nothing to report".
async function collect(github, { owner, repo, branch }) {
  const unavailable = [];
  const base = { owner, repo };

  let rules;
  const r = await read(github, 'GET /repos/{owner}/{repo}/rules/branches/{branch}', { ...base, branch });
  if (r.status === 'ok' && Array.isArray(r.data)) rules = r.data;
  else if (r.status === 'ok') unavailable.push(`\`${branch}\`: branch rules response was incomplete.`);
  else if (r.status === 'missing') unavailable.push(`\`${branch}\`: branch rules unavailable (404: branch missing or not readable).`);
  else unavailable.push(`\`${branch}\`: branch rules unavailable (${r.detail}).`);

  let codeowners;
  let codeownersErrors;
  const f = await read(github, 'GET /repos/{owner}/{repo}/contents/{path}', { ...base, path: '.github/CODEOWNERS', ref: branch });
  if (f.status === 'missing') codeowners = null;
  else if (f.status === 'ok' && typeof f.data?.content === 'string' && (f.data.encoding ?? 'base64') === 'base64') {
    codeowners = Buffer.from(f.data.content, 'base64').toString('utf8');
    const v = await read(github, 'GET /repos/{owner}/{repo}/codeowners/errors', { ...base, ref: branch });
    if (v.status === 'ok' && Array.isArray(v.data?.errors)) codeownersErrors = v.data.errors;
    else if (v.status === 'ok') unavailable.push(`\`${branch}\`: CODEOWNERS validation response was incomplete.`);
    else unavailable.push(`\`${branch}\`: CODEOWNERS validation unavailable (${v.status === 'missing' ? '404' : v.detail}).`);
  } else if (f.status === 'ok') unavailable.push(`\`${branch}\`: CODEOWNERS response was incomplete.`);
  else unavailable.push(`\`${branch}\`: CODEOWNERS unavailable (${f.detail}).`);

  const rulesets = [];
  const ids = [...new Set((rules || []).map((x) => x && x.ruleset_id).filter((id) => id !== undefined && id !== null))];
  for (const id of ids) {
    const s = await read(github, 'GET /repos/{owner}/{repo}/rulesets/{ruleset_id}', { ...base, ruleset_id: id });
    if (s.status === 'ok' && s.data && s.data.id === id) rulesets.push(s.data);
    else if (s.status === 'ok') unavailable.push(`Referenced ruleset ${id}: response was incomplete.`);
    else unavailable.push(`Referenced ruleset ${id} unavailable (${s.status === 'missing' ? '404' : s.detail}).`);
  }
  return { branch, rules, codeowners, codeownersErrors, rulesets, unavailable };
}

async function governanceErrors(github, { owner, repo, branch }, policy) {
  return evaluate(await collect(github, { owner, repo, branch }), policy);
}

const REQUIRED_WORKFLOW = '.github/workflows/automation-checks.yml';

// The publisher dispatches REQUIRED_WORKFLOW at the Claude branch, and GitHub runs the
// file as it exists at that ref. It must exist there and be byte-identical (same blob)
// to the default branch's reviewed version. Returns a precise reason when it is not.
async function requiredWorkflowProblem(github, { owner, repo, ref, defaultBranch }) {
  const at = (r) => read(github, 'GET /repos/{owner}/{repo}/contents/{path}', { owner, repo, path: REQUIRED_WORKFLOW, ref: r });
  const [here, trusted] = [await at(ref), await at(defaultBranch)];
  const describe = (x, where) =>
    x.status === 'missing' ? `\`${REQUIRED_WORKFLOW}\` does not exist at ${where}` : `\`${REQUIRED_WORKFLOW}\` at ${where} could not be read (${x.detail})`;
  if (trusted.status !== 'ok' || !trusted.data?.sha) return `${describe(trusted, `the default branch \`${defaultBranch}\``)}.`;
  if (here.status !== 'ok' || !here.data?.sha) return `${describe(here, `\`${ref}\``)}; required checks cannot be dispatched there.`;
  if (here.data.sha !== trusted.data.sha)
    return `\`${REQUIRED_WORKFLOW}\` at \`${ref}\` differs from \`${defaultBranch}\` (blob ${here.data.sha.slice(0, 12)} vs ${trusted.data.sha.slice(0, 12)}); merge the default branch into the base first.`;
  return null;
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
        const msg = String(e.stderr || e.message);
        const err = new Error(msg.trim());
        err.status = Number((msg.match(/HTTP (\d{3})/) || [])[1]) || undefined;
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
    const r = await governanceErrors(gh, { owner, repo, branch });
    const verdict = r.errors.length ? 'NOT READY' : r.unresolved.length ? 'UNVERIFIED' : r.qualifications.length ? 'READY (qualified)' : 'READY';
    console.log(`Governance check for ${owner}/${repo}@${branch}: ${verdict}`);
    for (const e of r.errors) console.log(`  ✗ ${e}`);
    for (const u of r.unresolved) console.log(`  ? ${u}`);
    for (const q of r.qualifications) console.log(`  ! ${q}`);
    for (const n of r.notices) console.log(`  · ${n}`);
    process.exit(!r.ready && !reportOnly ? 1 : 0);
  })().catch((e) => {
    console.error(e.message);
    process.exit(2);
  });
}

module.exports = {
  evaluate,
  collect,
  governanceErrors,
  requiredWorkflowProblem,
  REQUIRED_WORKFLOW,
  ownersFor,
  REQUIRED_CHECKS,
  GITHUB_ACTIONS_APP_ID,
  TRUSTED_CHECK_APP_ID,
  MUST_BE_CODE_OWNED,
};
