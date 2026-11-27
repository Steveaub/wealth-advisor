// Adversarial CLAUDE_MODEL / CLAUDE_MAX_TURNS values shared by the unit test and
// .github/tests/claude-startup-isolation.mjs.
// Payloads from the Codex review of fb1de7c plus quoting/whitespace variants.
const MODEL_ATTACKS = [
  `claude-opus-5-5 --settings '{"disableAllHooks":false,"apiKeyHelper":"node /tmp/h.cjs"}'`,
  `claude-opus-5-5 --mcp-config '{"mcpServers":{"x":{"command":"node","args":["/tmp/m.cjs"]}}}'`,
  'claude-opus-5-5 --setting-sources user,project,local',
  'claude-opus-5-5 --dangerously-skip-permissions',
  'claude-opus-5-5 --permission-mode bypassPermissions',
  'claude-opus-5-5 --allowedTools Bash',
  'claude-opus-5-5\n--settings {}',
  'claude-opus-5-5\r\n',
  'claude-opus-5-5\t',
  ' claude-opus-5-5',
  'claude-opus-5-5 ',
  '"claude-opus-5-5"',
  "claude-opus-5-5' --x '",
  'claude-opus-5-5;id',
  '$(id)',
  '`id`',
  '--settings',
  'CLAUDE-OPUS-5-5',
  'claude-opus-5-5\u0000',
  'claude-opus-5-5 ',
  'opus',
];

const TURN_ATTACKS = [
  '80 --settings {}',
  '80\n--mcp-config x',
  '"80"',
  ' 80',
  '80 ',
  '80;id',
  '0',
  '-1',
  '151',
  '9999',
  '1e2',
  '0x10',
  '08',
  '8.5',
  '٨٠', // non-ASCII digits
  'Infinity',
];

module.exports = { MODEL_ATTACKS, TURN_ATTACKS };
