// Run: node --test .github/scripts/claude-publish.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validateChanges, parseRawZ, globToRegExp, approvalErrors } = require('./claude-publish.cjs');
const { sha256 } = require('./claude-preflight.cjs');

const file = (p, dstMode = '100644', srcMode = '000000') => ({ path: p, srcMode, dstMode, status: 'A' });

test('globs', () => {
  assert.ok(globToRegExp('.github/**').test('.github/workflows/x.yml'));
  assert.ok(globToRegExp('**/package.json').test('package.json'));
  assert.ok(globToRegExp('**/package.json').test('apps/web/package.json'));
  assert.ok(globToRegExp('docs/*.md').test('docs/a.md'));
  assert.ok(!globToRegExp('docs/*.md').test('docs/sub/a.md'));
});

test('F2: protected files cannot be published', () => {
  const actionSensitive = ['.claude', '.claude/settings.json', '.mcp.json', '.claude.json', '.gitmodules', '.ripgreprc', 'CLAUDE.md', 'CLAUDE.local.md', '.husky/pre-commit', '.claude-pr/CLAUDE.md'];
  for (const p of [...actionSensitive, '.github/workflows/ci.yml', 'AGENTS.md', '.env', 'apps/.env.local', 'id.pem', '.gitattributes', '.npmrc']) {
    assert.ok(validateChanges([file(p)]).length, p);
  }
  assert.deepEqual(validateChanges([file('.env.example')]), []);
});

test('F2: dependency manifests need an explicit allow-list entry', () => {
  assert.ok(validateChanges([file('package.json', '100644', '100644')]).length);
  assert.deepEqual(validateChanges([file('package.json', '100644', '100644')], ['package.json']), []);
});

test('F2: allowed paths are enforced when the handoff lists them', () => {
  assert.deepEqual(validateChanges([file('docs/AUTOMATION_DRY_RUN.md')], ['docs/AUTOMATION_DRY_RUN.md']), []);
  assert.ok(validateChanges([file('src/app.ts')], ['docs/AUTOMATION_DRY_RUN.md']).length);
});

test('F2: symlinks, submodules, traversal, empty and oversized change sets are rejected', () => {
  assert.ok(validateChanges([file('link', '120000')]).length);
  assert.ok(validateChanges([file('vendor/x', '160000')]).length);
  assert.ok(validateChanges([file('../outside')]).length);
  assert.ok(validateChanges([]).length);
  assert.ok(validateChanges(Array.from({ length: 101 }, (_, i) => file(`f${i}.txt`))).length);
});

test('parseRawZ reads real git output including a symlink', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pub-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...a) => execFileSync('git', ['-c', 'core.symlinks=true', ...a], { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
  git('add', 'a.txt');
  // Stage a symlink entry directly so the test works on platforms without symlink support.
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: dir, input: '/etc/passwd' }).toString().trim();
  git('update-index', '--add', '--cacheinfo', `120000,${blob},evil`);
  const entries = parseRawZ(git('diff', '--cached', '--raw', '--no-renames', '-z', '4b825dc642cb6eb9a060e54bf8d69288fbee4904'));
  assert.deepEqual(entries.map((e) => [e.path, e.dstMode]).sort(), [['a.txt', '100644'], ['evil', '120000']]);
  assert.ok(validateChanges(entries).some((e) => /evil/.test(e)));
});

test('F3: publisher re-verifies the approved digest before pushing', async () => {
  const spec = 'approved text';
  const github = (bodyNow, labels = [{ name: 'claude-in-progress' }], branchExists = false) => ({
    rest: {
      issues: { get: async () => ({ data: { body: bodyNow, labels } }) },
      repos: { getBranch: async () => (branchExists ? { data: {} } : Promise.reject(new Error('404'))) },
    },
  });
  const inputs = { mode: 'implement', number: '7', digest: sha256(spec), target_branch: 'claude/issue-7-abc' };
  const ctx = { owner: 'o', repo: 'r' };
  assert.deepEqual(await approvalErrors(github(spec), ctx, inputs), []);
  assert.ok((await approvalErrors(github('edited'), ctx, inputs)).length);
  assert.ok((await approvalErrors(github(spec, []), ctx, inputs)).length);
  assert.ok((await approvalErrors(github(spec, undefined, true), ctx, inputs)).length);
  assert.ok((await approvalErrors(github(spec), ctx, { ...inputs, target_branch: 'feat/x' })).length);
});

test('F2/F3: remediation publishes only onto the unchanged PR head', async () => {
  const req = '@claude fix AG-1';
  const head = 'c'.repeat(40);
  const github = (prOver = {}, commentNow = req) => ({
    rest: {
      issues: { getComment: async () => ({ data: { body: commentNow } }) },
      pulls: { get: async () => ({ data: { state: 'open', user: { login: 'github-actions[bot]' }, head: { sha: head, ref: 'claude/issue-7-abc' }, ...prOver } }) },
    },
  });
  const inputs = { mode: 'remediate', number: '40', comment_id: '9', digest: sha256(req), base_sha: head, target_branch: 'claude/issue-7-abc' };
  const ctx = { owner: 'o', repo: 'r' };
  assert.deepEqual(await approvalErrors(github(), ctx, inputs), []);
  assert.ok((await approvalErrors(github({ head: { sha: 'd'.repeat(40), ref: 'claude/issue-7-abc' } }), ctx, inputs)).length);
  assert.ok((await approvalErrors(github({}, '@claude edited'), ctx, inputs)).length);
  assert.ok((await approvalErrors(github({ state: 'closed' }), ctx, inputs)).length);
});

test('F3: dispatch reports the exact cause: missing workflow, mismatch, or API failure', async () => {
  const { dispatchRequiredChecks } = require('./claude-publish.cjs');
  const { compliantState, governanceRequest } = require('./claude-governance.fixture.cjs');
  const run = async (mutate, dispatchError) => {
    const s = compliantState();
    mutate(s);
    const calls = [];
    const github = {
      request: governanceRequest(s),
      rest: {
        actions: {
          createWorkflowDispatch: async (p) => {
            calls.push(p);
            if (dispatchError) throw Object.assign(new Error(dispatchError.message), { status: dispatchError.status });
          },
        },
      },
    };
    const warnings = [];
    const note = await dispatchRequiredChecks(github, { warning: (w) => warnings.push(w) }, { owner: 'o', repo: 'r', ref: 'claude/issue-7-x', defaultBranch: 'main' });
    return { note, calls, warnings };
  };
  const ok = await run(() => {});
  assert.match(ok.note, /were dispatched/);
  assert.deepEqual(ok.calls, [{ owner: 'o', repo: 'r', workflow_id: 'automation-checks.yml', ref: 'claude/issue-7-x' }]);

  const missing = await run((s) => (s.workflowBlobs['claude/issue-7-x'] = null));
  assert.match(missing.note, /NOT dispatched: .*does not exist at `claude\/issue-7-x`/);
  assert.equal(missing.calls.length, 0, 'no dispatch when the workflow is absent');

  const differs = await run((s) => (s.workflowBlobs['claude/issue-7-x'] = 'd'.repeat(40)));
  assert.match(differs.note, /differs from `main`/);
  assert.equal(differs.calls.length, 0);

  for (const err of [
    { status: 403, message: 'Resource not accessible by integration' },
    { status: 422, message: "Workflow does not have 'workflow_dispatch' trigger" },
  ]) {
    const failed = await run(() => {}, err);
    assert.ok(failed.note.includes(`dispatch request failed (HTTP ${err.status}: `), failed.note);
    assert.ok(failed.note.includes(err.message), 'original error text is preserved');
    assert.doesNotMatch(failed.note, /does not exist/, 'API failures are not reported as a missing workflow');
  }
});
