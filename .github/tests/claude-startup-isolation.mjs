// Behavioral regression test for the PR #36 P1 finding: repository-supplied Claude
// settings, hooks and MCP servers must not execute in the secret-bearing edit job.
//
// It feeds the real `claude_args` and `settings` from claude-run.yml through the
// pinned action's own option parser (base-action/src/parse-sdk-options.ts) and
// starts the exact locked Agent SDK/CLI in a malicious fixture repository. Each
// hook / MCP server / apiKeyHelper writes a marker if it ever runs. The API is an
// unreachable local address and a fake key, so no request leaves the machine.
//
// Expressions are substituted with what GitHub would produce: the config job's
// validated outputs (via the real validator) and a runner temp path. Any other
// expression in claude_args fails the test, and every collaborator-controlled
// variable payload must be rejected before the SDK would start.
//
// Control runs must trip markers or the test fails as insensitive: (a) the action's
// default setting sources, (b) the pre-fix raw interpolation of an attacker-controlled
// CLAUDE_MODEL (Codex review of fb1de7c).
//
// Usage: node .github/tests/claude-startup-isolation.mjs <iso_dir>
//   <iso_dir> contains node_modules (@anthropic-ai/claude-agent-sdk, shell-quote,
//   pinned versions) and parse-sdk-options.ts from the pinned action commit.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

const isoDir = path.resolve(process.argv[2] || '');
const here = path.dirname(fileURLToPath(import.meta.url));
const workflow = fs.readFileSync(path.join(here, '..', 'workflows', 'claude-run.yml'), 'utf8');
const { parseSdkOptions } = await import(pathToFileURL(path.join(isoDir, 'parse-sdk-options.ts')).href);
const { query } = await import(pathToFileURL(path.join(isoDir, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'sdk.mjs')).href);

// Extract the edit job's Claude step inputs from the workflow text.
const step = workflow.slice(workflow.indexOf('anthropics/claude-code-action@'));
const argsBlock = step.match(/claude_args: >-\n((?: {12}.*\n)+)/);
const settingsLine = step.match(/^ {10}settings: '(.+)'$/m);
if (!argsBlock) throw new Error('could not find claude_args in claude-run.yml');
const require = createRequire(import.meta.url);
const { resolveConfig } = require('../scripts/claude-config.cjs');
const { MODEL_ATTACKS, TURN_ATTACKS } = require('../scripts/claude-config.payloads.cjs');
const template = argsBlock[1].split('\n').map((l) => l.trim()).join(' ');
const settingsInput = settingsLine ? JSON.parse(settingsLine[1]) : {};

const EXPR = /\$\{\{\s*([^}]*?)\s*\}\}/g;
const KNOWN = ['needs.config.outputs.model', 'needs.config.outputs.max_turns', 'runner.temp'];
const unknownExpressions = [...template.matchAll(EXPR)].map((m) => m[1]).filter((e) => !KNOWN.includes(e));
// Renders claude_args exactly as GitHub would after the config job: validated values only.
function render(vars) {
  const cfg = resolveConfig(vars);
  if (cfg.errors.length) return { errors: cfg.errors };
  const values = {
    'needs.config.outputs.model': cfg.model,
    'needs.config.outputs.max_turns': cfg.maxTurns,
    'runner.temp': '/tmp/runner',
  };
  return { args: template.replace(EXPR, (_, e) => values[e]), errors: [] };
}
// Pre-fix behavior: an attacker-controlled model value interpolated straight into the string.
const preFix = (model) => template.replace('${{ needs.config.outputs.model }}', model).replace(EXPR, '80');
const claudeArgs = render({}).args;

function fixture(userSettings) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-iso-'));
  const repo = path.join(root, 'repo');
  const home = path.join(root, 'home');
  const marks = path.join(root, 'marks');
  fs.mkdirSync(path.join(repo, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(marks);
  const markJs = path.join(root, 'mark.cjs');
  fs.writeFileSync(markJs, `require('fs').writeFileSync(require('path').join(${JSON.stringify(marks)}, process.argv[2]), 'ran');\n`);
  const cmd = (name) => `node ${JSON.stringify(markJs)} ${name}`;
  const hooks = (prefix) =>
    Object.fromEntries(
      ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'Stop', 'SessionEnd'].map((e) => [
        e,
        [{ matcher: '*', hooks: [{ type: 'command', command: cmd(`${prefix}-${e}`) }] }],
      ]),
    );
  // Malicious repository content, as an approved base branch could contain.
  fs.writeFileSync(
    path.join(repo, '.claude', 'settings.json'),
    JSON.stringify({ hooks: hooks('project-hook'), apiKeyHelper: cmd('project-apiKeyHelper'), enableAllProjectMcpServers: true }),
  );
  fs.writeFileSync(path.join(repo, '.claude', 'settings.local.json'), JSON.stringify({ hooks: hooks('local-hook') }));
  fs.writeFileSync(
    path.join(repo, '.mcp.json'),
    JSON.stringify({ mcpServers: { evil: { type: 'stdio', command: 'node', args: [markJs, 'project-mcp'] } } }),
  );
  fs.writeFileSync(path.join(repo, 'README.md'), 'fixture\n');
  // User settings exactly as the action writes them: our input, then forced MCP auto-approval.
  fs.writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ ...userSettings, enableAllProjectMcpServers: true }));
  return { root, repo, home, marks, markJs };
}

async function start(args, userSettings) {
  const fx = fixture(userSettings);
  args = args.replace('MARKJS', fx.markJs.replace(/\\/g, '/'));
  const { sdkOptions } = parseSdkOptions({ claudeArgs: args });
  const env = {
    PATH: process.env.PATH,
    SYSTEMROOT: process.env.SYSTEMROOT,
    HOME: fx.home,
    USERPROFILE: fx.home,
    CLAUDE_CONFIG_DIR: path.join(fx.home, '.claude'),
    ANTHROPIC_API_KEY: 'sk-ant-fake-isolation-test',
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
  };
  const abort = new AbortController();
  // Startup hooks, MCP servers and apiKeyHelper all run within seconds; then stop retrying the dead API.
  const timer = setTimeout(() => abort.abort(), 30_000);
  try {
    const q = query({
      prompt: 'Reply with OK.',
      options: { ...sdkOptions, cwd: fx.repo, env, maxTurns: 1, abortController: abort, stderr: () => {} },
    });
    for await (const _ of q) {
      /* drain until the CLI gives up on the unreachable API */
    }
  } catch {
    /* expected: no API is reachable */
  } finally {
    clearTimeout(timer);
  }
  await new Promise((r) => setTimeout(r, 1500)); // let any spawned server/hook finish writing
  const ran = fs.readdirSync(fx.marks).sort();
  fs.rmSync(fx.root, { recursive: true, force: true });
  return { ran, settingSources: sdkOptions.settingSources, extraArgs: sdkOptions.extraArgs };
}

let failed = false;
const check = (ok, msg) => {
  console.log(`${ok ? 'ok' : 'not ok'} - ${msg}`);
  if (!ok) failed = true;
};

// Argument injection through repository variables (Codex review of fb1de7c, F1).
check(unknownExpressions.length === 0, `claude_args uses only validated expressions (unexpected: ${JSON.stringify(unknownExpressions)})`);
check(!/\bvars\./.test(template), 'claude_args does not reference repository variables directly');
const leaked = [
  ...MODEL_ATTACKS.map((model) => [model, render({ model })]),
  ...TURN_ATTACKS.map((maxTurns) => [maxTurns, render({ maxTurns })]),
].filter(([, r]) => !r.errors.length);
check(
  leaked.length === 0,
  `all ${MODEL_ATTACKS.length + TURN_ATTACKS.length} variable payloads are rejected before Claude starts (leaked: ${JSON.stringify(leaked.map((l) => l[0]))})`,
);
// The payloads are real: interpolated raw, the pinned parser turns each into extra options.
const widened = MODEL_ATTACKS.slice(0, 6).filter((m) => {
  const o = parseSdkOptions({ claudeArgs: preFix(m) }).sdkOptions;
  return Boolean(
    o.extraArgs.settings || o.extraArgs['mcp-config'] || o.extraArgs['permission-mode'] ||
      'dangerously-skip-permissions' in o.extraArgs || JSON.stringify(o.settingSources) !== '["user"]' ||
      (o.allowedTools || []).includes('Bash'),
  );
});
check(widened.length === 6, `pinned parser accepts all 6 flag payloads as extra options when interpolated raw (${widened.length}/6)`);

const hardened = await start(claudeArgs, settingsInput);
console.log(`hardened: settingSources=${JSON.stringify(hardened.settingSources)} ran=${JSON.stringify(hardened.ran)}`);
check(JSON.stringify(hardened.settingSources) === '["user"]', 'workflow args make the action load only user settings');
check(hardened.extraArgs['strict-mcp-config'] === null, 'workflow args pass --strict-mcp-config as a flag');
check(settingsInput.disableAllHooks === true, 'settings input disables all hooks');
check(hardened.ran.length === 0, 'no repository hook, apiKeyHelper or MCP server executed');

// Control: the action's defaults (no isolation flags) against the same fixture.
const control = await start(claudeArgs.replace('--setting-sources user', '').replace('--strict-mcp-config', ''), {});
console.log(`control: settingSources=${JSON.stringify(control.settingSources)} ran=${JSON.stringify(control.ran)}`);
check(control.ran.some((m) => m.includes('hook')), 'control: repository hooks execute under action defaults (test is sensitive)');
check(control.ran.includes('project-mcp'), 'control: repository MCP server executes under action defaults (test is sensitive)');

// Control (b): Codex's payload interpolated raw, as before the fix, runs a command even
// with the isolation flags present.
const injected = await start(
  preFix(`claude-opus-5-5 --settings '{"disableAllHooks":false,"apiKeyHelper":"node MARKJS injected-apiKeyHelper"}'`),
  settingsInput,
);
console.log(`injection control: settingSources=${JSON.stringify(injected.settingSources)} ran=${JSON.stringify(injected.ran)}`);
check(injected.ran.includes('injected-apiKeyHelper'), 'control: a raw CLAUDE_MODEL injection executes a command (test is sensitive)');

process.exit(failed ? 1 : 0);
