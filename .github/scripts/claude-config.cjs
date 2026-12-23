// Validates the optional repository variables CLAUDE_MODEL and CLAUDE_MAX_TURNS
// before they reach Claude's launch arguments. Repository variables are editable
// by collaborators and the action re-parses `claude_args` as a shell string, so
// anything but an exact allowlisted model and a bounded integer is rejected:
// no whitespace, quotes, newlines or extra flags can pass.

const ALLOWED_MODELS = Object.freeze(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-1']);
const DEFAULT_MODEL = 'claude-opus-5-5';
const DEFAULT_MAX_TURNS = 80;
const MAX_TURNS_LIMIT = 150;

const show = (v) => JSON.stringify(String(v).slice(0, 80));

function resolveConfig({ model, maxTurns }) {
  const errors = [];
  let resolvedModel = DEFAULT_MODEL;
  if (model !== undefined && model !== '') {
    if (ALLOWED_MODELS.includes(model)) resolvedModel = model;
    else errors.push(`CLAUDE_MODEL ${show(model)} is not one of: ${ALLOWED_MODELS.join(', ')}.`);
  }
  let resolvedTurns = DEFAULT_MAX_TURNS;
  if (maxTurns !== undefined && maxTurns !== '') {
    if (/^[1-9][0-9]{0,2}$/.test(maxTurns) && Number(maxTurns) <= MAX_TURNS_LIMIT) resolvedTurns = Number(maxTurns);
    else errors.push(`CLAUDE_MAX_TURNS ${show(maxTurns)} must be a whole number from 1 to ${MAX_TURNS_LIMIT}.`);
  }
  return { model: resolvedModel, maxTurns: String(resolvedTurns), errors };
}

function run({ core }) {
  const cfg = resolveConfig({ model: process.env.CLAUDE_MODEL_VAR, maxTurns: process.env.CLAUDE_MAX_TURNS_VAR });
  if (cfg.errors.length) {
    core.setFailed(`Refusing to start Claude: ${cfg.errors.join(' ')}`);
    return;
  }
  core.setOutput('model', cfg.model);
  core.setOutput('max_turns', cfg.maxTurns);
  core.notice(`Claude model ${cfg.model}, max turns ${cfg.maxTurns}`);
}

module.exports = { resolveConfig, run, ALLOWED_MODELS, DEFAULT_MODEL, DEFAULT_MAX_TURNS, MAX_TURNS_LIMIT };
