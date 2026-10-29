// Gate for the Claude implementation workflow. Runs with no Anthropic secrets.
// Decides whether an approved handoff issue may launch Claude, and pins the
// approved base branch + SHA. Any doubt -> block and explain on the issue.

const LABELS = {
  approve: 'ready-for-claude',
  running: 'claude-in-progress',
  prOpen: 'claude-pr-open',
  blocked: 'claude-blocked',
};
const MAX_SPEC_CHARS = 20000;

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

function firstValue(text) {
  const line = (text || '')
    .split('\n')
    .map((l) => l.replace(/`/g, '').trim())
    .find((l) => l && l !== '_No response_');
  return line || '';
}

function parseHandoff(body) {
  const s = parseSections(body);
  const baseBranch = firstValue(s['approved base branch']);
  const baseSha = firstValue(s['approved base sha']).toLowerCase();
  const approval = s['founder approval'] || '';
  const errors = [];

  if (!s['approved specification']) errors.push('Missing "### Approved specification" section.');
  if (!s['acceptance criteria']) errors.push('Missing "### Acceptance criteria" section.');
  if (!baseBranch) errors.push('Missing "### Approved base branch".');
  else if (!/^[A-Za-z0-9._/-]+$/.test(baseBranch) || baseBranch.includes('..'))
    errors.push(`Base branch "${baseBranch}" contains unsupported characters.`);
  if (!/^[0-9a-f]{7,40}$/.test(baseSha))
    errors.push('"### Approved base SHA" must be a 7-40 character commit SHA (not "latest").');
  if (!/-\s*\[x\]/i.test(approval))
    errors.push('The "### Founder approval" checkbox is not ticked.');
  if ((body || '').length > MAX_SPEC_CHARS)
    errors.push(`Handoff is longer than ${MAX_SPEC_CHARS} characters; split it into smaller issues.`);

  return { baseBranch, baseSha, errors };
}

function slugify(title) {
  return (
    (title || 'task')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40)
      .replace(/-+$/, '') || 'task'
  );
}

async function run({ github, context, core }) {
  const { owner, repo } = context.repo;
  const issueNumber = Number(context.payload.issue?.number || context.payload.inputs?.issue_number);
  const runUrl = `${context.serverUrl}/${owner}/${repo}/actions/runs/${context.runId}`;

  const { data: issue } = await github.rest.issues.get({ owner, repo, issue_number: issueNumber });
  const labels = issue.labels.map((l) => (typeof l === 'string' ? l : l.name));

  const block = async (reasons) => {
    const body = [
      '### 🛑 Claude handoff blocked',
      '',
      ...reasons.map((r) => `- ${r}`),
      '',
      `Fix the issue, then re-apply the \`${LABELS.approve}\` label. [Preflight run](${runUrl})`,
      '<!-- ai-workflow:claude-preflight -->',
    ].join('\n');
    await github.rest.issues.createComment({ owner, repo, issue_number: issueNumber, body });
    await github.rest.issues.removeLabel({ owner, repo, issue_number: issueNumber, name: LABELS.approve }).catch(() => {});
    await github.rest.issues.addLabels({ owner, repo, issue_number: issueNumber, labels: [LABELS.blocked] });
    core.setOutput('approved', 'false');
  };

  // Duplicate / re-entry guards: skip silently, the earlier run owns the issue.
  if (labels.includes(LABELS.running) || labels.includes(LABELS.prOpen)) {
    core.notice(`Issue #${issueNumber} already has a Claude run or PR; ignoring duplicate trigger.`);
    core.setOutput('approved', 'false');
    return;
  }

  const reasons = [];
  if (issue.pull_request) reasons.push('Handoffs must be issues, not pull requests.');
  if (issue.state !== 'open') reasons.push('Issue is not open.');
  if (issue.user.login !== owner) reasons.push(`Issue author @${issue.user.login} is not the repository owner.`);

  const handoff = parseHandoff(issue.body);
  reasons.push(...handoff.errors);

  let baseHead = '';
  if (!handoff.errors.length) {
    try {
      const { data: branch } = await github.rest.repos.getBranch({ owner, repo, branch: handoff.baseBranch });
      baseHead = branch.commit.sha;
      if (!baseHead.startsWith(handoff.baseSha)) {
        reasons.push(
          `Base \`${handoff.baseBranch}\` moved: approved \`${handoff.baseSha}\`, current head \`${baseHead.slice(0, 12)}\`. ` +
            'Confirm the new head is still the right baseline and update "Approved base SHA".',
        );
      }
    } catch {
      reasons.push(`Base branch \`${handoff.baseBranch}\` does not exist.`);
    }
  }

  // One Claude implementation at a time, repo-wide, to avoid conflicting work.
  const { data: busy } = await github.rest.issues.listForRepo({ owner, repo, state: 'open', labels: LABELS.running });
  const others = busy.filter((i) => i.number !== issueNumber);
  if (others.length) reasons.push(`Another Claude task is running (#${others.map((i) => i.number).join(', #')}).`);

  const workBranch = `claude/issue-${issueNumber}-${slugify(issue.title)}`;
  const { data: existing } = await github.rest.pulls.list({ owner, repo, head: `${owner}:${workBranch}`, state: 'open' });
  if (existing.length) reasons.push(`PR #${existing[0].number} already exists for \`${workBranch}\`.`);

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
      `- Base: \`${handoff.baseBranch}\` @ \`${baseHead.slice(0, 12)}\``,
      `- Work branch: \`${workBranch}\``,
      `- [Workflow run](${runUrl})`,
      '<!-- ai-workflow:claude-started -->',
    ].join('\n'),
  });

  core.setOutput('approved', 'true');
  core.setOutput('issue_number', String(issueNumber));
  core.setOutput('base_branch', handoff.baseBranch);
  core.setOutput('base_sha', baseHead);
  core.setOutput('work_branch', workBranch);
  core.setOutput('title', issue.title);
  core.setOutput('spec', issue.body);
}

module.exports = { run, parseHandoff, parseSections, slugify, LABELS };
