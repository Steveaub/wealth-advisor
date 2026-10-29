// Trusted publisher for Claude's changes. Runs from default-branch code and never
// executes repository code. It re-checks the approval, validates the patch Claude
// produced without credentials, then commits and pushes exactly one permitted
// branch and opens (or comments on) the PR. It never merges.

const fs = require('node:fs');
const path = require('node:path');
const { sha256, LABELS, PUBLISHER } = require('./claude-preflight.cjs');
const { requiredWorkflowProblem, REQUIRED_WORKFLOW } = require('./claude-governance.cjs');

const MAX_PATCH_BYTES = 2_000_000;
const MAX_FILES = 100;
const ALLOWED_MODES = new Set(['000000', '100644', '100755']);
// Includes every path the pinned claude-code-action treats as startup-sensitive
// (restore-config.ts SENSITIVE_PATHS) and its .claude-pr/ snapshot.
const ALWAYS_DENIED = [
  '.github/**', '.claude', '.claude/**', '.claude-pr/**', '.claude.json', '.husky', '.husky/**',
  '.mcp.json', '.gitmodules', '.ripgreprc', '**/.gitattributes', 'CLAUDE.md', 'CLAUDE.local.md',
  'AGENTS.md', '**/.env', '**/.env.*', '**/*.pem', '**/*.key', '**/.npmrc',
];
const EXCEPTIONS = ['**/.env.example'];
// Dependency and toolchain manifests change only when the approved handoff lists them.
const NEEDS_EXPLICIT_ALLOW = [
  '**/package.json', '**/package-lock.json', '**/yarn.lock', '**/pnpm-lock.yaml',
  '**/pyproject.toml', '**/uv.lock', '**/requirements*.txt',
];

function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      re += glob[i + 2] === '/' ? '(?:.*/)?' : '.*';
      i += glob[i + 2] === '/' ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}
const matchesAny = (p, globs) => globs.some((g) => globToRegExp(g).test(p));

// Parses `git diff --cached --raw --no-renames -z` output.
function parseRawZ(output) {
  const parts = output.split('\0').filter((x) => x !== '');
  const entries = [];
  for (let i = 0; i < parts.length; i += 2) {
    const [srcMode, dstMode, , , status] = parts[i].replace(/^:/, '').split(' ');
    entries.push({ srcMode, dstMode, status, path: parts[i + 1] });
  }
  return entries;
}

function validateChanges(entries, allowedPaths = []) {
  const errors = [];
  if (!entries.length) errors.push('Claude produced no changes.');
  if (entries.length > MAX_FILES) errors.push(`Too many changed files (${entries.length} > ${MAX_FILES}).`);
  for (const e of entries) {
    const p = e.path;
    if (!p || p.startsWith('/') || p.split('/').includes('..') || /[\0\r\n]/.test(p)) {
      errors.push(`Unsafe path \`${p}\`.`);
      continue;
    }
    if (!ALLOWED_MODES.has(e.srcMode) || !ALLOWED_MODES.has(e.dstMode)) {
      errors.push(`\`${p}\`: file mode ${e.dstMode} (symlinks and submodules are not allowed).`);
    }
    if (matchesAny(p, ALWAYS_DENIED) && !matchesAny(p, EXCEPTIONS)) {
      errors.push(`\`${p}\` is protected and cannot be changed by Claude.`);
    } else if (matchesAny(p, NEEDS_EXPLICIT_ALLOW) && !matchesAny(p, allowedPaths)) {
      errors.push(`\`${p}\` changes dependencies; the handoff must list it under "Allowed paths".`);
    } else if (allowedPaths.length && !matchesAny(p, allowedPaths)) {
      errors.push(`\`${p}\` is outside the handoff's "Allowed paths".`);
    }
  }
  return errors;
}

// Re-verifies, immediately before publishing, that the approval still holds.
async function approvalErrors(github, { owner, repo }, inputs) {
  const errors = [];
  const number = Number(inputs.number);
  if (inputs.mode === 'implement') {
    const { data: issue } = await github.rest.issues.get({ owner, repo, issue_number: number });
    if (sha256(issue.body || '') !== inputs.digest) errors.push('Handoff text changed after approval.');
    if (!issue.labels.some((l) => (l.name || l) === LABELS.running)) errors.push(`Issue lost the ${LABELS.running} label.`);
    if (!inputs.target_branch.startsWith(`claude/issue-${number}-`)) errors.push('Unexpected target branch.');
    const exists = await github.rest.repos.getBranch({ owner, repo, branch: inputs.target_branch }).then(() => true, () => false);
    if (exists) errors.push(`Branch \`${inputs.target_branch}\` already exists.`);
  } else if (inputs.mode === 'remediate') {
    const { data: c } = await github.rest.issues.getComment({ owner, repo, comment_id: Number(inputs.comment_id) });
    if (sha256(c.body || '') !== inputs.digest) errors.push('Fix request was edited after approval.');
    const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: number });
    if (pr.state !== 'open') errors.push('PR is no longer open.');
    if (pr.head.sha !== inputs.base_sha) errors.push('PR branch moved since the fix was requested.');
    if (pr.head.ref !== inputs.target_branch || !pr.head.ref.startsWith('claude/')) errors.push('Unexpected target branch.');
    if (pr.user.login !== PUBLISHER) errors.push('PR was not opened by the Claude publisher.');
  } else {
    errors.push(`Unknown mode ${inputs.mode}.`);
  }
  return errors;
}

// GITHUB_TOKEN pushes start no pull_request workflows, but workflow_dispatch is allowed,
// so the publisher starts the default branch's required checks on Claude's branch.
// Preflight already required the reviewed workflow at the approved base; this re-checks
// the pushed ref and reports the exact reason when dispatch is impossible or fails.
async function dispatchRequiredChecks(github, core, { owner, repo, ref, defaultBranch }) {
  const problem = await requiredWorkflowProblem(github, { owner, repo, ref, defaultBranch });
  if (problem) {
    core.warning(problem);
    return `Required checks were NOT dispatched: ${problem}`;
  }
  try {
    await github.rest.actions.createWorkflowDispatch({ owner, repo, workflow_id: path.basename(REQUIRED_WORKFLOW), ref });
    return 'Required checks (`automation-tests`, `startup-isolation`) were dispatched on this branch.';
  } catch (e) {
    const detail = `HTTP ${e.status ?? '?'}: ${String(e.message).slice(0, 200)}`;
    core.warning(`Dispatch of ${REQUIRED_WORKFLOW} failed (${detail})`);
    return `Required checks were NOT dispatched: the dispatch request failed (${detail}).`;
  }
}

function readOr(file, fallback = '') {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return fallback;
  }
}

function testSection(dir, command) {
  const result = JSON.parse(readOr(path.join(dir, 'result.json'), '{}'));
  const tail = readOr(path.join(dir, 'tail.txt')).replace(/```/g, "'''");
  const status = !command ? '⏭️ no test command in the handoff' : result.exit_code === '0' ? '✅ passed' : `❌ exit ${result.exit_code ?? 'unknown'}`;
  return [
    '## Tests run by the credential-free test job',
    '',
    `- Command: ${command ? `\`${command}\`` : '_none_'}`,
    `- Result: ${status}${result.seconds ? ` in ${result.seconds}s` : ''}`,
    '- These results come from a job that runs repository code with no credentials. Treat them as reported, not attested.',
    tail ? `\n<details><summary>Last output</summary>\n\n\`\`\`\n${tail}\n\`\`\`\n</details>` : '',
  ].join('\n');
}

async function publish({ github, context, core, exec }) {
  const inputs = JSON.parse(process.env.INPUTS_JSON);
  const { owner, repo } = context.repo;
  const work = path.resolve(process.env.WORK_DIR);
  const claudeOut = process.env.CLAUDE_OUT;
  const testOut = process.env.TEST_OUT;
  const runUrl = `${context.serverUrl}/${owner}/${repo}/actions/runs/${context.runId}`;
  const allowedPaths = JSON.parse(inputs.allowed_paths || '[]');
  const git = (args, opts = {}) =>
    exec.getExecOutput('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], { cwd: work, ...opts });

  const fail = async (reasons) => {
    const body = ['### 🛑 Claude changes not published', '', ...reasons.map((r) => `- ${r}`), '', `[Run](${runUrl})`, '<!-- ai-workflow:claude-publish-blocked -->'].join('\n');
    await github.rest.issues.createComment({ owner, repo, issue_number: Number(inputs.number), body });
    if (inputs.mode === 'implement') {
      await github.rest.issues.removeLabel({ owner, repo, issue_number: Number(inputs.number), name: LABELS.running }).catch(() => {});
      await github.rest.issues.addLabels({ owner, repo, issue_number: Number(inputs.number), labels: [LABELS.blocked] });
    }
    core.setOutput('reported', 'true');
    core.setFailed(reasons.join(' '));
  };

  const reasons = await approvalErrors(github, { owner, repo }, inputs);
  if (reasons.length) return fail(reasons);

  const patchFile = path.join(claudeOut, 'changes.patch');
  const size = fs.existsSync(patchFile) ? fs.statSync(patchFile).size : 0;
  // Claude's text is untrusted: strip HTML comments so it cannot forge workflow markers.
  const note = readOr(path.join(claudeOut, 'pr-body.md')).replace(/<!--[\s\S]*?-->/g, '').slice(0, 30000);
  if (size === 0) return fail(['Claude produced no changes.', ...(note ? [`Claude's note:\n\n${note.slice(0, 6000)}`] : [])]);
  if (size > MAX_PATCH_BYTES) return fail([`Patch is ${size} bytes (limit ${MAX_PATCH_BYTES}).`]);

  const head = (await git(['rev-parse', 'HEAD'])).stdout.trim();
  if (head !== inputs.base_sha) return fail([`Checkout is at ${head}, expected approved ${inputs.base_sha}.`]);
  const applied = await git(['apply', '--index', '--whitespace=nowarn', patchFile], { ignoreReturnCode: true });
  if (applied.exitCode !== 0) return fail([`Patch does not apply to the approved base: ${applied.stderr.slice(0, 500)}`]);
  const raw = (await git(['diff', '--cached', '--raw', '--no-renames', '-z'])).stdout;
  const errors = validateChanges(parseRawZ(raw), allowedPaths);
  if (errors.length) return fail(errors);

  const subject = inputs.mode === 'implement' ? `claude: implement #${inputs.number}` : `claude: apply founder fix request on #${inputs.number}`;
  await git([
    '-c', 'user.name=github-actions[bot]',
    '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com',
    'commit', '--no-verify', '-m', subject,
    '-m', `Approved digest: sha256:${inputs.digest}\nBase: ${inputs.base_sha}\nRun: ${runUrl}`,
    '-m', 'Co-Authored-By: Claude <noreply@anthropic.com>',
  ]);

  // Credentials exist only in this one push's environment. No --force: the
  // server rejects anything that is not a new branch or a fast-forward.
  const auth = Buffer.from(`x-access-token:${process.env.GIT_PUSH_TOKEN}`).toString('base64');
  await git(['push', `https://github.com/${owner}/${repo}.git`, `HEAD:refs/heads/${inputs.target_branch}`], {
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${auth}`,
    },
  });

  const checksNote = await dispatchRequiredChecks(github, core, {
    owner,
    repo,
    ref: inputs.target_branch,
    defaultBranch: context.payload.repository?.default_branch || 'main',
  });
  const tests = [testSection(testOut, inputs.test_command), `- ${checksNote}`].join('\n');
  const provenance = `Approved digest \`sha256:${inputs.digest}\` · base \`${inputs.base_sha}\` · [run](${runUrl})`;

  if (inputs.mode === 'implement') {
    const firstLine = (note.match(/^#\s+(.+)$/m) || [])[1] || inputs.title;
    const title = `[Claude] ${firstLine.replace(/^\[Claude\]\s*/, '')}`.slice(0, 120);
    const body = [
      `> Published by the trusted Claude publisher. ${provenance}`,
      '',
      note || '_Claude did not write a description._',
      '',
      tests,
      '',
      `<!-- ai-workflow:claude-pr issue=${inputs.number} digest=${inputs.digest} -->`,
    ].join('\n');
    const { data: pr } = await github.rest.pulls.create({ owner, repo, base: inputs.pr_base, head: inputs.target_branch, title, body });
    await github.rest.issues.removeLabel({ owner, repo, issue_number: Number(inputs.number), name: LABELS.running }).catch(() => {});
    await github.rest.issues.addLabels({ owner, repo, issue_number: Number(inputs.number), labels: [LABELS.prOpen] });
    await github.rest.issues.createComment({
      owner, repo, issue_number: Number(inputs.number),
      body: `### ✅ Claude opened ${pr.html_url}\n\nAwaiting independent review and founder decision. Nothing merges automatically. [Run](${runUrl})\n<!-- ai-workflow:claude-finished -->`,
    });
  } else {
    await github.rest.issues.createComment({
      owner, repo, issue_number: Number(inputs.number),
      body: [`### 🔧 Claude pushed a fix for comment ${inputs.comment_id}`, '', provenance, '', note || '', '', tests, '<!-- ai-workflow:claude-remediated -->'].join('\n'),
    });
  }
  core.setOutput('reported', 'true');
}

module.exports = { publish, validateChanges, parseRawZ, globToRegExp, approvalErrors, dispatchRequiredChecks, ALWAYS_DENIED };
