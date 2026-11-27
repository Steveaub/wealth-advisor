// Run: node --test .github/scripts/claude-config.test.cjs
const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveConfig, run, ALLOWED_MODELS } = require('./claude-config.cjs');

const { MODEL_ATTACKS, TURN_ATTACKS } = require('./claude-config.payloads.cjs');

test('defaults when variables are unset or empty', () => {
  for (const vars of [{}, { model: '', maxTurns: '' }]) {
    assert.deepEqual(resolveConfig(vars), { model: 'claude-opus-5-5', maxTurns: '80', errors: [] });
  }
});

test('accepts every allowlisted model and bounded integers', () => {
  for (const model of ALLOWED_MODELS) assert.equal(resolveConfig({ model }).model, model);
  for (const t of ['1', '80', '150']) assert.equal(resolveConfig({ maxTurns: t }).maxTurns, t);
});

test('rejects argument-injection and malformed model values', () => {
  for (const model of MODEL_ATTACKS) {
    const r = resolveConfig({ model });
    assert.equal(r.errors.length, 1, JSON.stringify(model));
  }
});

test('rejects argument-injection and malformed max-turns values', () => {
  for (const maxTurns of TURN_ATTACKS) {
    const r = resolveConfig({ maxTurns });
    assert.equal(r.errors.length, 1, JSON.stringify(maxTurns));
  }
});

test('run fails the job and sets no outputs on a bad value', () => {
  const calls = { outputs: {}, failed: null };
  const core = { setOutput: (k, v) => (calls.outputs[k] = v), setFailed: (m) => (calls.failed = m), notice() {} };
  process.env.CLAUDE_MODEL_VAR = MODEL_ATTACKS[0];
  process.env.CLAUDE_MAX_TURNS_VAR = '80';
  run({ core });
  assert.match(calls.failed, /Refusing to start Claude/);
  assert.deepEqual(calls.outputs, {});
  process.env.CLAUDE_MODEL_VAR = '';
  process.env.CLAUDE_MAX_TURNS_VAR = '';
  calls.failed = null;
  run({ core });
  assert.equal(calls.failed, null);
  assert.deepEqual(calls.outputs, { model: 'claude-opus-5-5', max_turns: '80' });
});
