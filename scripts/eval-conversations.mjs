// Runs the conversation evaluation and prints failure rates by category and mode.
// `--update` also rewrites the committed baseline and docs/CONVERSATION_EVAL_RESULTS.md.
// No network: Gemini mode replays recorded model replies (see docs/CONVERSATION_EVAL.md).
import { spawnSync } from 'node:child_process';

const update = process.argv.includes('--update');
// One fixed command string (no user input), run through the shell so npx resolves on Windows.
const result = spawnSync('npx vitest run src/test/conversation-eval.test.ts --silent=false', {
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, EVAL_REPORT: '1', ...(update ? { EVAL_UPDATE: '1' } : {}) },
});
process.exitCode = result.status ?? 1;
