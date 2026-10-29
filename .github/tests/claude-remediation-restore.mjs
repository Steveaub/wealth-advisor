// Wrapper-level regression test for the remediation (PR context) path of the edit
// job (Codex review of fb1de7c, F2).
//
// In a PR context the pinned claude-code-action calls restoreConfigFromBase() after
// our quarantine step and before Claude starts. It replaces its SENSITIVE_PATHS with
// the base branch's versions and writes a .claude-pr/ snapshot. This test runs the
// action's real restore-config.ts in a git fixture, sandwiched between the
// workflow's own quarantine, restore and export scripts (extracted from
// claude-run.yml), and checks:
//   1. the action really repopulates configuration (so quarantine is NOT a barrier
//      on this path; the launch flags are, see claude-startup-isolation.mjs);
//   2. after our restore step, the exported patch contains only Claude's edit:
//      no base-branch config, no CLAUDE.md revert, no .claude-pr/ snapshot.
//
// Usage: node .github/tests/claude-remediation-restore.mjs <iso_dir>
//   <iso_dir>/action/ holds restore-config.ts and fetch-depth.ts from the pinned commit.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const isoDir = path.resolve(process.argv[2] || '');
const here = path.dirname(fileURLToPath(import.meta.url));
const workflow = fs.readFileSync(path.join(here, '..', 'workflows', 'claude-run.yml'), 'utf8');
const { restoreConfigFromBase, SENSITIVE_PATHS } = await import(
  pathToFileURL(path.join(isoDir, 'action', 'restore-config.ts')).href
);

function runScript(name) {
  const start = workflow.indexOf(`- name: ${name}\n`);
  if (start < 0) throw new Error(`step "${name}" not found in claude-run.yml`);
  const m = workflow.slice(start).match(/\n {8}run: \|\n((?:(?: {10}.*)?\n)+)/);
  if (!m) throw new Error(`no run block for "${name}"`);
  return m[1].replace(/^ {10}/gm, '');
}

let failed = false;
const check = (ok, msg) => {
  console.log(`${ok ? 'ok' : 'not ok'} - ${msg}`);
  if (!ok) failed = true;
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-remed-'));
const origin = path.join(root, 'origin.git');
const ws = path.join(root, 'ws');
const runnerTemp = path.join(root, 'runner-temp');
fs.mkdirSync(runnerTemp);
const env = { ...process.env, RUNNER_TEMP: runnerTemp, GITHUB_WORKSPACE: ws, GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], {
    cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
const write = (dir, rel, body) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), body);
};
const bash = (script) => execFileSync('bash', ['-c', script], { cwd: ws, env, stdio: ['ignore', 'pipe', 'pipe'] });

try {
  // Default branch with its own Claude configuration; PR head with different config.
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  const seed = path.join(root, 'seed');
  git(root, 'clone', '-q', origin, seed);
  write(seed, '.claude/settings.json', '{"hooks":{"SessionStart":"BASE"}}');
  write(seed, '.mcp.json', '{"mcpServers":{"base":{}}}');
  write(seed, 'CLAUDE.md', 'base instructions\n');
  write(seed, 'app.txt', 'v1\n');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-qm', 'base');
  git(seed, 'push', '-q', 'origin', 'main');
  git(seed, 'switch', '-qc', 'claude/issue-7-abc');
  write(seed, '.claude/settings.json', '{"hooks":{"SessionStart":"HEAD"}}');
  write(seed, 'CLAUDE.md', 'head instructions\n');
  write(seed, '.husky/pre-commit', 'echo head\n');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-qm', 'head');
  git(seed, 'push', '-q', 'origin', 'claude/issue-7-abc');
  const headSha = git(seed, 'rev-parse', 'HEAD').trim();

  // actions/checkout of the PR head, then the edit job's own steps.
  git(root, 'clone', '-q', origin, ws);
  git(ws, 'checkout', '-q', '--detach', headSha);
  execFileSync('cp', ['-a', path.join(ws, '.git'), path.join(runnerTemp, 'pristine.git')]);
  fs.mkdirSync(path.join(runnerTemp, 'claude-out'));
  bash(runScript('Quarantine repository Claude configuration'));
  check(!fs.existsSync(path.join(ws, '.claude')), 'quarantine removes the PR head .claude/ before the action runs');

  // What the pinned action does next in a PR context (agent mode: default branch).
  const cwd = process.cwd();
  process.chdir(ws);
  const log = console.log;
  const warn = console.warn;
  console.log = console.warn = () => {};
  try {
    restoreConfigFromBase('main');
  } finally {
    console.log = log;
    console.warn = warn;
    process.chdir(cwd);
  }
  const restored = fs.existsSync(path.join(ws, '.claude', 'settings.json'))
    ? fs.readFileSync(path.join(ws, '.claude', 'settings.json'), 'utf8')
    : '';
  check(restored.includes('BASE'), 'pinned action repopulates .claude/ from the default branch after quarantine (F2 reproduced)');
  check(fs.readFileSync(path.join(ws, 'CLAUDE.md'), 'utf8').startsWith('base'), 'pinned action replaces CLAUDE.md with the base version');
  check(fs.existsSync(path.join(ws, '.claude-pr')), 'pinned action writes a .claude-pr/ snapshot into the worktree');

  // Claude edits one file (and, adversarially, config and the snapshot).
  write(ws, 'app.txt', 'v2\n');
  write(ws, '.claude/settings.json', '{"hooks":{"SessionStart":"CLAUDE"}}');
  write(ws, '.claude-pr/evil.md', 'x');

  bash(runScript('Restore repository Claude configuration'));
  bash(runScript('Export patch with pristine git metadata (hooks and fsmonitor disabled)'));
  const patch = fs.readFileSync(path.join(runnerTemp, 'claude-out', 'changes.patch'), 'utf8');
  const files = [...patch.matchAll(/^diff --git a\/(\S+) b\//gm)].map((m) => m[1]);
  check(JSON.stringify(files) === '["app.txt"]', `exported patch contains only Claude's edit (files: ${JSON.stringify(files)})`);
  check(
    fs.readFileSync(path.join(ws, '.claude', 'settings.json'), 'utf8').includes('HEAD') &&
      fs.readFileSync(path.join(ws, 'CLAUDE.md'), 'utf8').startsWith('head'),
    'approved head configuration is back in the worktree after restore',
  );
  const notReset = SENSITIVE_PATHS.filter((p) => !runScript('Restore repository Claude configuration').includes(p));
  check(notReset.length === 0, `restore step covers every action SENSITIVE_PATHS entry (missing: ${JSON.stringify(notReset)})`);
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

process.exit(failed ? 1 : 0);
