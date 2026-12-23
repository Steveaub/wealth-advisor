// Gates for Claude implementation and remediation. Run from trusted default-branch
// code with no AI or write credentials beyond issue/PR comments and labels.
// Approval is bound to an exact text snapshot (sha256) and base SHA; anything
// unexpected blocks and is explained on the issue or PR.

const crypto = require('node:crypto');
const { governanceErrors, requiredWorkflowProblem } = require('./claude-governance.cjs');

const LABELS = {
  approve: 'ready-for-claude',
  running: 'claude-in-progress',
  prOpen: 'claude-pr-open',
  blocked: 'claude-blocked',
};
const MAX_SPEC_CHARS = 20000;
const PUBLISHER = 'github-actions[bot]';
const PR_MARKER = /<!-- ai-workflow:claude-pr issue=(\d+) digest=([0-9a-f]{64}) -->/;

const sha256 = (text) => crypto.createHash('sha256').update(text ?? '', 'utf8').digest('hex');

// Splits "### Heading\n\nvalue" sections (GitHub issue-form output and the
// ChatGPT handoff format share this shape).
function parseSections(body) {
  const sections = {};
  let current = null;
  for (const line of (body || '').replace(/\r\n/g, '\n').split('\n')) {
    const heading = line.match(/^#{2,3}\s+(.+?)\s*$/);
    if (heading) {
      current = heading[1].toLowerCase();
      sections[current] = [];
    } else if (current) {
      sections[current].push(line);
    }
  }
  for (const key of Object.keys(sections)) {
    sections[key] = sections[key].join('\n').trim();
  }
  return sections;
}

function listValues(text) {
  return (text || '')
    .split('\n')
    .map((l) => l.replace(/^\s*[-*]\s*/, '').replace(/`/g, '').trim())
    .filter((l) => l && l !== '_No response_');
}

const firstValue = (text) => listValues(text)[0] || '';

function parseHandoff(body) {
  const s = parseSections(body);
  const baseBranch = firstValue(s['approved base branch']);
  const baseSha = firstValue(s['approved base sha']).toLowerCase();
  const testCommand = firstValue(s['test command']);
  const allowedPaths = listValues(s['allowed paths']);
  const errors = [];

  if (!s['approved specification']) errors.push('Missing "### Approved specification" section.');
  if (!s['acceptance criteria']) errors.push('Missing "### Acceptance criteria" section.');
  if (!baseBranch) errors.push('Missing "### Approved base branch".');
  else if (!/^[A-Za-z0-9._/-]+$/.test(baseBranch) || baseBranch.includes('..'))
    errors.push(`Base branch "${baseBranch}" contains unsupported characters.`);
  else if (baseBranch.startsWith('claude/')) errors.push('The base branch cannot be a claude/* work branch.');
  if (!/^[0-9a-f]{40}$/.test(baseSha)) errors.push('"### Approved base SHA" must be the full 40-character commit SHA.');
  if (testCommand.length > 300) errors.push('"### Test command" must be one line of at most 300 characters.');
  if (allowedPaths.some((p) => p.startsWith('/') || p.includes('..')))
    errors.push('"### Allowed paths" entries must be repository-relative globs.');
  if (!/-\s*\[x\]/i.test(s['founder approval'] || '')) errors.push('The "### Founder approval" checkbox is not ticked.');
  if ((body || '').length > MAX_SPEC_CHARS)
    errors.push(`Handoff is longer than ${MAX_SPEC_CHARS} characters; split it into smaller issues.`);

  return { baseBranch, baseSha, testCommand, allowedPaths, errors };
}

// F4: a re-run keeps the original event (and its owner sender); only the
// triggering actor and attempt number reveal who started this execution.
function triggerErrors({ owner, triggeringActor, runAttempt }) {
  const errors = [];
  if (triggeringActor !== owner) errors.push(`Run was initiated by @${triggeringActor}, not the repository owner.`);
  if (String(runAttempt) !== '1') errors.push('Re-runs cannot reuse an earlier approval; approve again for a fresh run.');
  return errors;
}

// Everything Claude produces eventually lands on the default branch, whose ruleset,
// CODEOWNERS and required checks are the merge gate (docs/AI_WORKFLOW.md → Governance).
// Those protections also keep these gates, the trusted scripts and the launch-value
// allowlist from changing without Code Owner review. Development bases are not
// required to be protected: Claude only ever pushes its own claude/* branch.
// Missing or unobtainable evidence blocks, exactly like a missing protection.
async function governanceGate(github, { owner, repo, defaultBranch, ref, policy }) {
  const g = await governanceErrors(github, { owner, repo, branch: defaultBranch }, policy);
  const reasons = [...g.errors, ...g.unresolved.map((u) => `Unverified: ${u}`)];
  // The approved revision must carry the reviewed required-check workflow, or the PR
  // cannot receive its required checks (Codex review of b809a44, finding 3).
  const workflow = await requiredWorkflowProblem(github, { owner, repo, ref, defaultBranch });
  if (workflow) reasons.push(workflow);
  return { reasons, qualifications: g.qualifications };
}

async function nonOwnerEditors(github, owner, repo, number) {
  const q = `query($owner:String!,$repo:String!,$number:Int!){repository(owner:$owner,name:$repo){issue(number:$number){userContentEdits(first:100){nodes{editor{login}}}}}}`;
  const res = await github.graphql(q, { owner, repo, number });
  const nodes = res.repository.issue.userContentEdits.nodes || [];
  return [...new Set(nodes.map((n) => n.editor?.login || 'unknown').filter((l) => l !== owner))];
}

function env(context) {
  return {
    owner: context.repo.owner,
    repo: context.repo.repo,
    triggeringActor: process.env.TRIGGERING_ACTOR,
    runAttempt: process.env.RUN_ATTEMPT,
    defaultBranch: context.payload.repository?.default_branch || 'main',
    runUrl: `${context.serverUrl}/${context.repo.owner}/${context.repo.repo}/actions/runs/${context.runId}`,
  };
}

async function runImplement({ github, context, core, policy }) {
  const { owner, repo, runUrl, defaultBranch, ...trigger } = env(context);
  const issueNumber = context.payload.issue.number;
  const approvedBody = context.payload.issue.body || ''; // snapshot at the moment of approval
  const digest = sha256(approvedBody);
  core.setOutput('approved', 'false');

  const replay = triggerErrors({ owner, ...trigger });
  if (replay.length) return core.notice(replay.join(' '));

  const { data: issue } = await github.rest.issues.get({ owner, repo, issue_number: issueNumber });
  const labels = issue.labels.map((l) => (typeof l === 'string' ? l : l.name));
  if (labels.includes(LABELS.running) || labels.includes(LABELS.prOpen)) {
    return core.notice(`Issue #${issueNumber} already has a Claude run or PR; ignoring duplicate trigger.`);
  }
  if (!labels.includes(LABELS.approve)) {
    return core.notice(`Issue #${issueNumber} no longer carries ${LABELS.approve}; ignoring stale approval.`);
  }

  const block = async (reasons) => {
    const body = [
      '### 🛑 Claude handoff blocked',
      '',
      ...reasons.map((r) => `- ${r}`),
      '',
      `Fix the issue, then re-apply \`${LABELS.approve}\`. Approved digest: \`${digest.slice(0, 16)}\`. [Preflight run](${runUrl})`,
      '<!-- ai-workflow:claude-preflight -->',
    ].join('\n');
    await github.rest.issues.createComment({ owner, repo, issue_number: issueNumber, body });
    await github.rest.issues.removeLabel({ owner, repo, issue_number: issueNumber, name: LABELS.approve }).catch(() => {});
    await github.rest.issues.addLabels({ owner, repo, issue_number: issueNumber, labels: [LABELS.blocked] });
  };

  const reasons = [];
  let qualifications = [];
  if (issue.pull_request) reasons.push('Handoffs must be issues, not pull requests.');
  if (issue.state !== 'open') reasons.push('Issue is not open.');
  if (issue.user.login !== owner) reasons.push(`Issue author @${issue.user.login} is not the repository owner.`);
  if (sha256(issue.body || '') !== digest) {
    reasons.push('The specification changed after it was approved. Review the current text and approve again.');
  }
  const editors = await nonOwnerEditors(github, owner, repo, issueNumber);
  if (editors.length) reasons.push(`Issue text was edited by non-owners (@${editors.join(', @')}).`);

  const handoff = parseHandoff(approvedBody);
  reasons.push(...handoff.errors);

  if (!handoff.errors.length) {
    try {
      const { data: branch } = await github.rest.repos.getBranch({ owner, repo, branch: handoff.baseBranch });
      if (branch.commit.sha !== handoff.baseSha) {
        reasons.push(
          `Base \`${handoff.baseBranch}\` moved: approved \`${handoff.baseSha.slice(0, 12)}\`, current \`${branch.commit.sha.slice(0, 12)}\`.`,
        );
      }
      const gate = await governanceGate(github, { owner, repo, defaultBranch, ref: handoff.baseSha, policy });
      reasons.push(...gate.reasons);
      qualifications = gate.qualifications;
    } catch (e) {
      reasons.push(`Base branch \`${handoff.baseBranch}\` could not be verified (${e.status || e.message}).`);
    }
  }

  // Defense in depth; the workflow-level `claude-agent` concurrency group serializes runs.
  const { data: busy } = await github.rest.issues.listForRepo({ owner, repo, state: 'open', labels: LABELS.running });
  const others = busy.filter((i) => i.number !== issueNumber);
  if (others.length) reasons.push(`Another Claude task is running (#${others.map((i) => i.number).join(', #')}).`);

  const workBranch = `claude/issue-${issueNumber}-${digest.slice(0, 12)}`;
  const { data: open } = await github.rest.pulls.list({ owner, repo, state: 'open', per_page: 100 });
  const existing = open.find((p) => p.head.ref.startsWith(`claude/issue-${issueNumber}-`));
  if (existing) reasons.push(`PR #${existing.number} already exists for this issue.`);

  if (reasons.length) return block(reasons);

  await github.rest.issues.removeLabel({ owner, repo, issue_number: issueNumber, name: LABELS.approve }).catch(() => {});
  await github.rest.issues.removeLabel({ owner, repo, issue_number: issueNumber, name: LABELS.blocked }).catch(() => {});
  await github.rest.issues.addLabels({ owner, repo, issue_number: issueNumber, labels: [LABELS.running] });
  await github.rest.issues.createComment({
    owner,
    repo,
    issue_number: issueNumber,
    body: [
      '### 🤖 Claude picked up this handoff',
      '',
      `- Approved spec digest: \`sha256:${digest}\``,
      `- Base: \`${handoff.baseBranch}\` @ \`${handoff.baseSha}\``,
      `- Work branch: \`${workBranch}\``,
      `- Test command: ${handoff.testCommand ? `\`${handoff.testCommand}\`` : '_none_'}`,
      ...qualifications.map((q) => `- Governance qualification: ${q}`),
      `- [Workflow run](${runUrl})`,
      '<!-- ai-workflow:claude-started -->',
    ].join('\n'),
  });

  core.setOutput('approved', 'true');
  core.setOutput('number', String(issueNumber));
  core.setOutput('base_sha', handoff.baseSha);
  core.setOutput('target_branch', workBranch);
  core.setOutput('pr_base', handoff.baseBranch);
  core.setOutput('title', issue.title);
  core.setOutput('spec', `<approved_handoff>\n${approvedBody}\n</approved_handoff>`);
  core.setOutput('digest', digest);
  core.setOutput('test_command', handoff.testCommand);
  core.setOutput('allowed_paths', JSON.stringify(handoff.allowedPaths));
}

async function runRemediate({ github, context, core, policy }) {
  const { owner, repo, runUrl, defaultBranch, ...trigger } = env(context);
  const prNumber = context.payload.issue.number;
  const comment = context.payload.comment;
  const instruction = comment.body || '';
  const digest = sha256(instruction);
  core.setOutput('approved', 'false');

  const replay = triggerErrors({ owner, ...trigger });
  if (replay.length) return core.notice(replay.join(' '));

  const reasons = [];
  if (comment.user.login !== owner) reasons.push('Only the repository owner can request Claude fixes.');
  if (!instruction.startsWith('@claude')) reasons.push('Fix requests must start with `@claude`.');
  const { data: current } = await github.rest.issues.getComment({ owner, repo, comment_id: comment.id });
  if (sha256(current.body || '') !== digest) reasons.push('The fix request was edited after it was posted; post a new comment.');

  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: prNumber });
  if (pr.state !== 'open') reasons.push('PR is not open.');
  if (pr.head.repo?.full_name !== `${owner}/${repo}`) reasons.push('PR head is not in this repository.');
  if (!pr.head.ref.startsWith('claude/')) reasons.push('Claude only updates its own `claude/*` PRs.');
  if (pr.user.login !== PUBLISHER) reasons.push(`PR was not opened by the Claude publisher (${PUBLISHER}).`);

  let handoff = { testCommand: '', allowedPaths: [], errors: [] };
  let handoffBody = '';
  const marker = (pr.body || '').match(PR_MARKER);
  if (!marker) {
    reasons.push('PR body has no Claude handoff marker.');
  } else {
    const { data: issue } = await github.rest.issues.get({ owner, repo, issue_number: Number(marker[1]) });
    handoffBody = issue.body || '';
    if (sha256(handoffBody) !== marker[2]) reasons.push(`Handoff #${marker[1]} changed since this PR was created.`);
    handoff = parseHandoff(handoffBody);
    reasons.push(...handoff.errors.map((e) => `Handoff #${marker[1]}: ${e}`));
  }
  if (!reasons.length) reasons.push(...(await governanceGate(github, { owner, repo, defaultBranch, ref: pr.head.sha, policy })).reasons);

  if (reasons.length) {
    await github.rest.issues.createComment({
      owner,
      repo,
      issue_number: prNumber,
      body: ['### 🛑 Claude fix request not accepted', '', ...reasons.map((r) => `- ${r}`), '', `[Run](${runUrl})`, '<!-- ai-workflow:claude-preflight -->'].join('\n'),
    });
    return;
  }

  core.setOutput('approved', 'true');
  core.setOutput('number', String(prNumber));
  core.setOutput('base_sha', pr.head.sha);
  core.setOutput('target_branch', pr.head.ref);
  core.setOutput('pr_base', pr.base.ref);
  core.setOutput('title', pr.title);
  core.setOutput('spec', `<founder_fix_request comment_id="${comment.id}">\n${instruction}\n</founder_fix_request>\n\n<approved_handoff>\n${handoffBody}\n</approved_handoff>`);
  core.setOutput('digest', digest);
  core.setOutput('comment_id', String(comment.id));
  core.setOutput('test_command', handoff.testCommand);
  core.setOutput('allowed_paths', JSON.stringify(handoff.allowedPaths));
}

module.exports = {
  runImplement,
  runRemediate,
  parseHandoff,
  parseSections,
  triggerErrors,
  governanceGate,
  sha256,
  LABELS,
  PUBLISHER,
  PR_MARKER,
};
