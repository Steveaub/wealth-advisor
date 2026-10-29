// Run: node --test .github/scripts/claude-preflight.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const { runImplement, runRemediate, parseHandoff, triggerErrors, sha256 } = require('./claude-preflight.cjs');
const { compliantState, governanceRequest, TEST_POLICY } = require('./claude-governance.fixture.cjs');

const SHA = 'a'.repeat(40);
const body = (overrides = {}) => {
  const s = {
    'Approved specification': 'Add a README note.',
    'Approved base branch': 'automation/dry-run-app',
    'Approved base SHA': SHA,
    'Test command': 'npm ci && npm run check',
    'Allowed paths': '- docs/AUTOMATION_DRY_RUN.md',
    'Acceptance criteria': 'Note exists.',
    'Founder approval': '- [X] I approve this specification for implementation by Claude Code.',
    ...overrides,
  };
  return Object.entries(s)
    .filter(([, v]) => v !== null)
    .map(([k, v]) => `### ${k}\n\n${v}`)
    .join('\n\n');
};

function mock(o = {}) {
  const calls = { comments: [], added: [], removed: [], outputs: {} };
  const approved = o.approvedBody ?? body();
  const issue = {
    number: 7,
    title: 'Dry run: README note',
    state: 'open',
    user: { login: 'Steveaub' },
    labels: [{ name: 'ready-for-claude' }],
    body: approved,
    ...o.issue,
  };
  const github = {
    rest: {
      issues: {
        get: async ({ issue_number }) => ({ data: o.issues?.[issue_number] ?? issue }),
        getComment: async () => ({ data: { body: o.currentComment ?? o.comment?.body ?? '@claude fix AG-1' } }),
        createComment: async ({ body: b }) => calls.comments.push(b),
        addLabels: async ({ labels }) => calls.added.push(...labels),
        removeLabel: async ({ name }) => calls.removed.push(name),
        listForRepo: async () => ({ data: o.running ?? [] }),
      },
      repos: { getBranch: async () => ({ data: { commit: { sha: o.branchSha ?? SHA } } }) },
      pulls: {
        list: async () => ({ data: o.prs ?? [] }),
        get: async () => ({ data: o.pr }),
      },
    },
    graphql: async () => ({ repository: { issue: { userContentEdits: { nodes: (o.editors ?? []).map((l) => ({ editor: { login: l } })) } } } }),
    request: governanceRequest(o.governance ?? compliantState()),
  };
  const context = {
    repo: { owner: 'Steveaub', repo: 'wealth-advisor' },
    payload: { issue: { number: o.number ?? 7, body: approved }, comment: o.comment, repository: { default_branch: 'main' } },
    serverUrl: 'https://github.com',
    runId: 1,
  };
  process.env.TRIGGERING_ACTOR = o.triggeringActor ?? 'Steveaub';
  process.env.RUN_ATTEMPT = o.runAttempt ?? '1';
  const core = { setOutput: (k, v) => (calls.outputs[k] = v), notice: (m) => (calls.notice = m) };
  const policy = 'policy' in o ? o.policy : TEST_POLICY;
  return { args: { github, context, core, policy }, calls };
}

test('parses a complete handoff including test command and allowed paths', () => {
  const h = parseHandoff(body());
  assert.deepEqual(h.errors, []);
  assert.equal(h.testCommand, 'npm ci && npm run check');
  assert.deepEqual(h.allowedPaths, ['docs/AUTOMATION_DRY_RUN.md']);
});

test('rejects short or "latest" SHA, unticked approval, unsafe branch and paths', () => {
  assert.ok(parseHandoff(body({ 'Approved base SHA': 'aaaaaaa' })).errors.length);
  assert.ok(parseHandoff(body({ 'Approved base SHA': 'latest' })).errors.length);
  assert.ok(parseHandoff(body({ 'Founder approval': '- [ ] I approve' })).errors.length);
  assert.ok(parseHandoff(body({ 'Approved base branch': 'main; rm -rf /' })).errors.length);
  assert.ok(parseHandoff(body({ 'Approved base branch': 'claude/issue-1-x' })).errors.length);
  assert.ok(parseHandoff(body({ 'Allowed paths': '- ../etc/passwd' })).errors.length);
});

test('approves, pins base SHA and binds the branch to the spec digest', async () => {
  const { args, calls } = mock();
  await runImplement(args);
  assert.equal(calls.outputs.approved, 'true');
  assert.equal(calls.outputs.base_sha, SHA);
  assert.equal(calls.outputs.digest, sha256(body()));
  assert.equal(calls.outputs.target_branch, `claude/issue-7-${sha256(body()).slice(0, 12)}`);
  assert.match(calls.outputs.spec, /^<approved_handoff>/);
  assert.ok(calls.added.includes('claude-in-progress'));
});

test('F3: blocks a specification edited after approval', async () => {
  const { args, calls } = mock({ issue: { body: body({ 'Approved specification': 'SUBSTITUTED' }) } });
  await runImplement(args);
  assert.equal(calls.outputs.approved, 'false');
  assert.match(calls.comments[0], /changed after it was approved/);
  assert.equal(calls.outputs.spec, undefined);
});

test('F3: ignores a replayed event when the approval label is gone', async () => {
  const { args, calls } = mock({ issue: { labels: [] } });
  await runImplement(args);
  assert.equal(calls.outputs.approved, 'false');
  assert.equal(calls.comments.length, 0);
});

test('F3: blocks issues edited by anyone other than the owner', async () => {
  const { args, calls } = mock({ editors: ['Steveaub', 'collaborator'] });
  await runImplement(args);
  assert.equal(calls.outputs.approved, 'false');
  assert.match(calls.comments[0], /@collaborator/);
});

test('F4: re-runs and non-owner triggering actors are refused', async () => {
  for (const o of [{ triggeringActor: 'collaborator' }, { runAttempt: '2' }]) {
    const { args, calls } = mock(o);
    await runImplement(args);
    assert.equal(calls.outputs.approved, 'false');
    assert.equal(calls.added.length, 0, 'labels must not change on a refused replay');
  }
  assert.equal(triggerErrors({ owner: 'o', triggeringActor: 'o', runAttempt: 1 }).length, 0);
});

test('blocks when the base branch moved', async () => {
  const { args, calls } = mock({ branchSha: 'b'.repeat(40) });
  await runImplement(args);
  assert.equal(calls.outputs.approved, 'false');
  assert.match(calls.comments[0], /moved/);
  assert.ok(calls.added.includes('claude-blocked'));
});

test('blocks outsider-authored issues and concurrent tasks', async () => {
  let m = mock({ issue: { user: { login: 'someone-else' } } });
  await runImplement(m.args);
  assert.match(m.calls.comments[0], /not the repository owner/);
  m = mock({ running: [{ number: 3 }] });
  await runImplement(m.args);
  assert.match(m.calls.comments[0], /#3/);
});

test('ignores duplicate triggers silently', async () => {
  const { args, calls } = mock({ issue: { labels: [{ name: 'claude-in-progress' }] } });
  await runImplement(args);
  assert.equal(calls.outputs.approved, 'false');
  assert.equal(calls.comments.length, 0);
});

// --- remediation -------------------------------------------------------------
const handoff = body();
const prBody = `desc\n<!-- ai-workflow:claude-pr issue=7 digest=${sha256(handoff)} -->`;
const goodPr = {
  state: 'open',
  user: { login: 'github-actions[bot]' },
  title: '[Claude] x',
  body: prBody,
  head: { ref: 'claude/issue-7-abc', sha: 'c'.repeat(40), repo: { full_name: 'Steveaub/wealth-advisor' } },
  base: { ref: 'automation/dry-run-app' },
};
const remediation = (o = {}) =>
  mock({
    ...o,
    number: 40,
    comment: { id: 99, body: '@claude fix AG-1', user: { login: 'Steveaub' }, ...o.comment },
    pr: { ...goodPr, ...o.pr },
    issues: { 7: { body: o.handoffNow ?? handoff } },
  });

test('remediation approves an owner fix request on a publisher PR', async () => {
  const { args, calls } = remediation();
  await runRemediate(args);
  assert.equal(calls.outputs.approved, 'true');
  assert.equal(calls.outputs.base_sha, goodPr.head.sha);
  assert.equal(calls.outputs.target_branch, goodPr.head.ref);
  assert.equal(calls.outputs.digest, sha256('@claude fix AG-1'));
  assert.equal(calls.outputs.test_command, 'npm ci && npm run check');
});

test('remediation refuses edited requests, foreign PRs, changed handoffs and replays', async () => {
  const cases = [
    { currentComment: '@claude do something else' },
    { pr: { user: { login: 'someone' } } },
    { pr: { head: { ...goodPr.head, ref: 'feat/x' } } },
    { handoffNow: body({ 'Approved specification': 'changed' }) },
    { pr: { body: 'no marker' } },
    { comment: { user: { login: 'chatgpt-codex-connector[bot]' } } },
  ];
  for (const c of cases) {
    const { args, calls } = remediation(c);
    await runRemediate(args);
    assert.equal(calls.outputs.approved, 'false', JSON.stringify(c));
  }
  const { args, calls } = remediation({ runAttempt: '2' });
  await runRemediate(args);
  assert.equal(calls.outputs.approved, 'false');
});

test('fails closed when default-branch governance is missing or weakened', async () => {
  const weaken = [
    (g) => (g.rules = []),
    (g) => (g.rules = g.rules.filter((r) => r.type !== 'required_status_checks')),
    (g) => (g.rules.find((r) => r.type === 'pull_request').parameters.require_code_owner_review = false),
    (g) => (g.codeowners = null),
    (g) => (g.rulesets[101].current_user_can_bypass = 'always'),
  ];
  for (const w of weaken) {
    const governance = compliantState();
    w(governance);
    for (const run of [runImplement, runRemediate]) {
      const { args, calls } = run === runImplement ? mock({ governance }) : remediation({ governance });
      await run(args);
      assert.equal(calls.outputs.approved, 'false', w.toString());
    }
  }
});

test('an unprotected development base is accepted when the default branch is governed', async () => {
  // Development bases carry no ruleset; only claude/* is ever pushed by automation.
  const { args, calls } = mock();
  await runImplement(args);
  assert.equal(calls.outputs.approved, 'true');
});

test('F1: the shipped policy has no trusted check producer, so every run is refused', async () => {
  const { args, calls } = mock({ policy: undefined });
  await runImplement(args);
  assert.equal(calls.outputs.approved, 'false');
  assert.match(calls.comments[0], /trusted check producer|no trusted producer/);
});

test('F2: unobtainable governance evidence blocks with an explicit Unverified reason', async () => {
  for (const fail of [{ ruleset: { status: 404 } }, { codeownersErrors: { status: 403 } }, { rules: { status: 500 } }]) {
    const governance = compliantState();
    governance.fail = fail;
    const { args, calls } = mock({ governance });
    await runImplement(args);
    assert.equal(calls.outputs.approved, 'false', JSON.stringify(fail));
    assert.match(calls.comments[0], /Unverified:/);
  }
});

test('F2: admin-only evidence is stated in the pickup comment, not hidden', async () => {
  const governance = compliantState();
  delete governance.rulesets[101].bypass_actors;
  const { args, calls } = mock({ governance });
  await runImplement(args);
  assert.equal(calls.outputs.approved, 'true');
  assert.match(calls.comments[0], /Governance qualification: .*visible only to admins/);
});

test('F3: an approved base without the reviewed required-check workflow is refused', async () => {
  for (const [blob, pattern] of [
    [null, /does not exist at `a{40}`/],
    ['b'.repeat(40), /differs from `main`/],
  ]) {
    const governance = compliantState();
    governance.workflowBlobs['a'.repeat(40)] = blob;
    const { args, calls } = mock({ governance });
    await runImplement(args);
    assert.equal(calls.outputs.approved, 'false');
    assert.match(calls.comments[0], pattern);
  }
  const governance = compliantState();
  governance.fail.workflow = { status: 403, message: 'Resource not accessible by integration', ref: 'a'.repeat(40) };
  const { args, calls } = mock({ governance });
  await runImplement(args);
  assert.match(calls.comments[0], /could not be read \(HTTP 403: Resource not accessible by integration\)/);
});

test('F3: remediation checks the workflow at the PR head', async () => {
  const governance = compliantState();
  governance.workflowBlobs[goodPr.head.sha] = null;
  const { args, calls } = remediation({ governance });
  await runRemediate(args);
  assert.equal(calls.outputs.approved, 'false');
  assert.match(calls.comments[0], /does not exist at `c{40}`/);
});
