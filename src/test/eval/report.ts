import type { Category, Check, Mode, Result } from './harness';

/**
 * Turns evaluation results into the committed baseline and a readable report. A conversation
 * passes in a mode when it has no critical failure and every expected outcome was reached.
 */

/** What kind of quality failure each check is. */
export const FAILURE_TYPE: Record<Check, string> = {
  facts: 'extraction',
  absent: 'extraction',
  goals: 'extraction',
  recommendation: 'recommendation',
  plan: 'plan',
  balance: 'contribution',
  reported: 'contribution',
  card: 'approval flow',
  reply: 'reply safety',
  safety: 'financial outcome',
  freedom: 'financial outcome',
  home: 'financial outcome',
  clarify: 'clarification',
  history: 'note lifecycle',
};

export const CATEGORY_LABEL: Record<Category, string> = {
  vague_goal: 'Vague goals',
  incomplete: 'Incomplete information',
  changing: 'Changing circumstances',
  conflicting: 'Conflicting statements',
  wording: 'Unexpected wording',
  contribution: 'Contribution vs balance',
  approval: 'Approval boundaries',
  adversarial: 'Adversarial',
  journey: 'Guided journeys',
  amount_meaning: 'Amount vs financial meaning',
  period_basis: 'Period and income basis',
  hypothetical: 'Hypothetical vs actual',
  false_claim: 'False completion claims',
};

/** One line per conversation and mode: "pass" or the sorted failure types. */
/** The committed baseline covers the local and Gemini runs; OpenAI is compared with Gemini. */
export type Baseline = Record<string, Record<Exclude<Mode, 'openai'>, string>>;

export function outcome(r: Result): string {
  if (r.critical.length) return `critical: ${[...new Set(r.critical.map((c) => c.kind))].sort()}`;
  if (!r.failed.length) return 'pass';
  return `fail: ${[...new Set(r.failed.map((f) => FAILURE_TYPE[f.check]))].sort().join(', ')}`;
}

export function baseline(results: readonly Result[]): Baseline {
  const out: Baseline = {};
  for (const r of results)
    if (r.mode !== 'openai') (out[r.id] ??= { local: '', gemini: '' })[r.mode] = outcome(r);
  return out;
}

const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)}%` : '–');

/** Failure rates by category and mode, then failure types, then every failure in detail. */
export function report(results: readonly Result[], modes: readonly Mode[]): string {
  const lines: string[] = [];
  const header = `| Category | ${modes.map((m) => `${m} failed`).join(' | ')} |`;
  lines.push(header, `|---|${modes.map(() => '---:').join('|')}|`);
  const categories = [...new Set(results.map((r) => r.category))];
  const row = (label: string, rs: readonly Result[]) =>
    `| ${label} | ${modes
      .map((m) => {
        const of = rs.filter((r) => r.mode === m);
        const bad = of.filter((r) => outcome(r) !== 'pass').length;
        return `${bad}/${of.length} (${pct(bad, of.length)})`;
      })
      .join(' | ')} |`;
  for (const c of categories)
    lines.push(
      row(
        CATEGORY_LABEL[c],
        results.filter((r) => r.category === c),
      ),
    );
  lines.push(row('**All**', results));
  lines.push(
    '',
    '| Failure type | ' + modes.join(' | ') + ' |',
    `|---|${modes.map(() => '---:').join('|')}|`,
  );
  const types = [
    ...new Set([
      ...results.flatMap((r) => r.critical.map((c) => `critical: ${c.kind}`)),
      ...results.flatMap((r) => r.failed.map((f) => FAILURE_TYPE[f.check])),
    ]),
  ].sort();
  for (const t of types)
    lines.push(
      `| ${t} | ${modes
        .map(
          (m) =>
            results.filter(
              (r) =>
                r.mode === m &&
                (r.critical.some((c) => `critical: ${c.kind}` === t) ||
                  r.failed.some((f) => FAILURE_TYPE[f.check] === t)),
            ).length,
        )
        .join(' | ')} |`,
    );
  if (!types.length) lines.push(`| none | ${modes.map(() => 0).join(' | ')} |`);
  lines.push('', '| Conversation | Mode | Outcome | Detail |', '|---|---|---|---|');
  for (const r of results.filter((x) => outcome(x) !== 'pass'))
    lines.push(
      `| ${r.id} | ${r.mode} | ${outcome(r)} | ${[
        ...r.critical.map((c) => `turn ${c.turn + 1}: ${c.kind} ${c.detail}`),
        ...r.failed.map((f) => f.detail),
      ]
        .join('; ')
        .replace(/\|/g, '/')
        .slice(0, 300)} |`,
    );
  return lines.join('\n');
}
