// Run: node --test .github/scripts/claude-preflight.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const { run, parseHandoff, slugify } = require('./claude-preflight.cjs');

const SHA = 'a'.repeat(40);
const body = (overrides = {}) => {
  const s = {
    'Approved specification': 'Add a README note.',
    'Approved base branch': 'automation/dry-run',
    'Approved base SHA': SHA.slice(0, 12),
    'Acceptance criteria': 'Note exists.',
    'Founder approval': '- [X] I approve this specification for implementation by Claude Code.',
    ...overrides,
  };
  return Object.entries(s)
    .filter(([, v]) => v !== null)
    .map(([k, v]) => `### ${k}\n\n${v}`)
    .join('\n\n');
};

function mock({ issue = {}, branchSha = SHA, running = [], prs = [] } = {}) {
  const calls = { comments: [], added: [], removed: [], outputs: {} };
  const theIssue = {
    number: 7,
    title: 'Dry run: README note',
    state: 'open',
    user: { login: 'Steveaub' },
    labels: [{ name: 'ready-for-claude' }],
    body: body(),
    ...issue,
  };
  const github = {
    rest: {
      issues: {
        get: async () => ({ data: theIssue }),
        createComment: async ({ body: b }) => calls.comments.push(b),
        addLabels: async ({ labels }) => calls.added.push(...labels),
        removeLabel: async ({ name }) => calls.removed.push(name),
        listForRepo: async () => ({ data: running }),
      },
      repos: {
        getBranch: async () => {
          if (!branchSha) throw new Error('404');
          return { data: { commit: { sha: branchSha } } };
        },
      },
      pulls: { list: async () => ({ data: prs }) },
    },
  };
  const context = {
    repo: { owner: 'Steveaub', repo: 'wealth-advisor' },
    payload: { issue: { number: 7 } },
    serverUrl: 'https://github.com',
    runId: 1,
  };
  const core = { setOutput: (k, v) => (calls.outputs[k] = v), notice: () => {} };
  return { args: { github, context, core }, calls };
}

test('parses a complete handoff', () => {
  const h = parseHandoff(body());
  assert.deepEqual(h.errors, []);
  assert.equal(h.baseBranch, 'automation/dry-run');
});

test('rejects missing SHA, "latest" and unticked approval', () => {
  assert.ok(parseHandoff(body({ 'Approved base SHA': 'latest' })).errors.length);
  assert.ok(parseHandoff(body({ 'Approved base SHA': null })).errors.length);
  assert.ok(parseHandoff(body({ 'Founder approval': '- [ ] I approve' })).errors.length);
  assert.ok(parseHandoff(body({ 'Approved base branch': 'main; rm -rf /' })).errors.length);
});

test('approves and pins the base SHA', async () => {
  const { args, calls } = mock();
  await run(args);
  assert.equal(calls.outputs.approved, 'true');
  assert.equal(calls.outputs.base_sha, SHA);
  assert.equal(calls.outputs.work_branch, 'claude/issue-7-dry-run-readme-note');
  assert.ok(calls.added.includes('claude-in-progress'));
  assert.ok(calls.removed.includes('ready-for-claude'));
});

test('blocks when the base branch moved', async () => {
  const { args, calls } = mock({ branchSha: 'b'.repeat(40) });
  await run(args);
  assert.equal(calls.outputs.approved, 'false');
  assert.match(calls.comments[0], /moved/);
  assert.ok(calls.added.includes('claude-blocked'));
});

test('blocks outsider-authored issues', async () => {
  const { args, calls } = mock({ issue: { user: { login: 'someone-else' } } });
  await run(args);
  assert.equal(calls.outputs.approved, 'false');
  assert.match(calls.comments[0], /not the repository owner/);
});

test('blocks when another Claude task is running', async () => {
  const { args, calls } = mock({ running: [{ number: 3 }] });
  await run(args);
  assert.equal(calls.outputs.approved, 'false');
  assert.match(calls.comments[0], /#3/);
});

test('ignores duplicate triggers silently', async () => {
  const { args, calls } = mock({ issue: { labels: [{ name: 'claude-in-progress' }] } });
  await run(args);
  assert.equal(calls.outputs.approved, 'false');
  assert.equal(calls.comments.length, 0);
});

test('slugify is bounded and safe', () => {
  assert.equal(slugify('[Claude] Fix: $(evil) && more!!'), 'claude-fix-evil-more');
  assert.ok(slugify('x'.repeat(100)).length <= 40);
});
