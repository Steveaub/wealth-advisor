'use client';
import { useState } from 'react';
import { money } from '@/components/format';
import type { FinancialFact } from '@/lib/profile/facts';
import { GOAL_FIGURE_LABEL } from '@/lib/profile/planning';
import type { HomeComparison, ScenarioRow } from '@/lib/state/compare';
import { TEST_IDS } from '@/lib/testids';
import styles from './advisor.module.css';
import { HowCalculated } from './how-calculated';
import { fieldLabel, needs, oneDecimal } from './labels';
import { tradeoffLines } from './plan-model';

/** Option A withheld because another goal comes first (PR #64): the current path, from Picture. */
function currentPathText(p: HomeComparison['currentPath']): string {
  const first = p?.savesFirst.length
    ? p.savesFirst.length < 2
      ? p.savesFirst[0]
      : `${p.savesFirst.slice(0, -1).join(', ')} and ${p.savesFirst.at(-1)}`
    : 'another goal';
  const gaps = (p?.waitingOn ?? []).flatMap((w) =>
    w.missing.map((m) => `the ${GOAL_FIGURE_LABEL[m]} for the ${w.name}`),
  );
  const when = gaps.length
    ? `The home can’t be timed on it until you add ${gaps.join(' and ')}.`
    : p?.homeMonth == null
      ? 'The Picture shows what it still needs.'
      : `On it, the home cash is ready in month ${p.homeMonth}, as the Picture shows.`;
  return `Not shown: your current path saves for ${first} before the home, and this option plans for the home alone. ${when} The other options are alternatives that plan for the home alone.`;
}

const late = (n: number | null) =>
  n === null ? '' : n === 0 ? ' (on target)' : n > 0 ? ` (${n} late)` : ` (${-n} early)`;

/** S6: fixed scenarios A–D side by side, each with its tradeoffs; C adds its cut window. */
export function ScenarioCompare({
  comparison,
  selectedId,
  goalTargetCents,
  travelCents,
  ledger,
  onChoose,
}: {
  comparison: HomeComparison;
  selectedId?: string;
  goalTargetCents: number | null;
  travelCents: number | null;
  ledger: readonly FinancialFact[];
  onChoose: (row: ScenarioRow) => void;
}) {
  return (
    <div className={styles.scenarios}>
      <p className={styles.muted}>
        Simulated, month by month, from your confirmed numbers. Not a mortgage approval or an
        affordability check; income and spending stay constant except the stated changes.
      </p>
      {comparison.rows.map((row) => (
        <ScenarioCard
          key={row.scenario.id}
          row={row}
          selected={row.scenario.id === selectedId}
          comparison={comparison}
          goalTargetCents={goalTargetCents}
          travelCents={travelCents}
          ledger={ledger}
          onChoose={() => onChoose(row)}
        />
      ))}
    </div>
  );
}

function ScenarioCard({
  row,
  selected,
  comparison,
  goalTargetCents,
  travelCents,
  ledger,
  onChoose,
}: {
  row: ScenarioRow;
  selected: boolean;
  comparison: HomeComparison;
  goalTargetCents: number | null;
  travelCents: number | null;
  ledger: readonly FinancialFact[];
  onChoose: () => void;
}) {
  const [showSensitivity, setShowSensitivity] = useState(false);
  const { scenario, outcome, summary: s } = row;
  return (
    <section
      className={styles.scenario}
      data-testid={TEST_IDS.scenarioCard}
      data-scenario={scenario.id}
      data-selected={selected}
      aria-labelledby={`scenario-${scenario.id}`}
    >
      <h3 id={`scenario-${scenario.id}`}>
        {scenario.id}. {scenario.label}
      </h3>
      {outcome.status === 'blocked' && <p className={styles.needs}>{needs(outcome.missing)}</p>}
      {outcome.status === 'unavailable' && (
        <p className={styles.reason} data-testid={TEST_IDS.scenarioUnavailable}>
          {outcome.reason === 'post_purchase_budget'
            ? 'Can’t be calculated with these housing costs: after the purchase nothing would be left in necessities, so there is no monthly budget to measure emergency cash against. You can check the housing cost after the purchase in Edit goal details.'
            : currentPathText(comparison.currentPath)}
        </p>
      )}
      {outcome.status === 'invalid' && (
        <p className={styles.reason}>
          Month {outcome.month} would need more than you have: you have {money(outcome.limitCents)}{' '}
          available to save.
        </p>
      )}
      {outcome.status === 'ready' && s && (
        <>
          <div className={styles.figures}>
            <Fig label="Planned monthly savings" value={money(s.monthlyCents)} />
            <Fig
              label="Reserve full"
              value={s.reserveMonth === null ? 'Not funded' : `Month ${s.reserveMonth}`}
            />
            <Fig label="Home cash ready" value={`Month ${s.homeMonth}${late(s.monthsVsTarget)}`} />
            <Fig
              label="Final home month"
              value={`${money(s.finalHomeCents)}${s.finalUnallocatedCents ? ` (+${money(s.finalUnallocatedCents)} left)` : ''}`}
            />
            <Fig label="Not yet allocated" value={money(s.unallocatedCents)} />
            <Fig label="Reserve at purchase" value={money(s.reserveAtPurchaseCents)} />
            <Fig label="Coverage after" value={`${oneDecimal(s.post.runwayMonths)} mo`} />
            <Fig label="Top-up" value={money(s.post.topUpCents)} />
            <Fig label="Available to save after purchase" value={money(s.post.roomCents)} />
            <Fig
              label="Top-up months"
              value={
                s.post.topUpMonths
                  ? `${s.post.topUpMonths.from}–${s.post.topUpMonths.through} (${s.post.topUpMonths.through - s.post.topUpMonths.from + 1})`
                  : '—'
              }
            />
          </div>
          <ul className={styles.list}>
            {tradeoffLines(scenario, s, outcome.result.tradeoffs, goalTargetCents).map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
          <details>
            <summary>Where the money goes</summary>
            <p className={styles.muted}>
              {money(s.contributedCents)} set aside over {s.homeMonth} months:{' '}
              {money(s.toReserveCents)} to emergency cash, {money(s.toHomeCents)} to the home fund,{' '}
              {money(s.unallocatedCents)} not assigned. Money already saved for the home, emergency
              cash and investments stay separate; only planned monthly savings are allocated.
            </p>
          </details>
          {s.windows.length > 0 && (
            <div data-testid={TEST_IDS.cutWindow}>
              {s.windows.map((w) => (
                <p key={w.field}>
                  {fieldLabel(w.field)[0].toUpperCase() + fieldLabel(w.field).slice(1)}{' '}
                  {money(w.deltaCents < 0 ? -w.deltaCents : w.deltaCents)}/mo{' '}
                  {w.deltaCents < 0 ? 'less' : 'more'}, months {w.fromMonth}–{w.throughMonth}
                  {travelCents !== null &&
                    `; back to ${money(travelCents)}/mo from month ${w.throughMonth + 1}`}
                </p>
              ))}
              {scenario.id === 'C' && comparison.sensitivity.length > 0 && (
                <button
                  type="button"
                  className={styles.link}
                  aria-expanded={showSensitivity}
                  onClick={() => setShowSensitivity(!showSensitivity)}
                >
                  What if travel comes back sooner?
                </button>
              )}
            </div>
          )}
          {scenario.id === 'C' && showSensitivity && <Sensitivity comparison={comparison} />}
          <HowCalculated trace={outcome.result.trace} ledger={ledger} />
          <div className={styles.row}>
            <button
              type="button"
              className={selected ? styles.button : styles.primary}
              data-testid={TEST_IDS.scenarioChoose}
              onClick={onChoose}
            >
              {selected ? 'Chosen — rebuild plan' : `Choose ${scenario.id}`}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

function Sensitivity({ comparison }: { comparison: HomeComparison }) {
  const golden = comparison.sensitivity[0];
  const deadline = comparison.deadlineMonth;
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table} data-testid={TEST_IDS.sensitivityTable}>
        <caption className={styles.muted}>Scenario C: when travel is restored</caption>
        <thead>
          <tr>
            <th scope="col">Travel restored</th>
            <th scope="col">Home cash ready</th>
            <th scope="col">Top-up done</th>
            <th scope="col">Effect</th>
          </tr>
        </thead>
        <tbody>
          {comparison.sensitivity.map((r, i) => {
            const effects: string[] = [];
            if (r.homeMonth !== null && deadline !== null && r.homeMonth > deadline)
              effects.push(`Home ${r.homeMonth - deadline} months after target`);
            if (
              i > 0 &&
              r.topUpMonthCount !== null &&
              golden.topUpMonthCount !== null &&
              r.topUpMonthCount > golden.topUpMonthCount &&
              r.homeMonth === golden.homeMonth
            )
              effects.push(`Top-up ${r.topUpMonthCount - golden.topUpMonthCount} month longer`);
            return (
              <tr key={r.restoredFromMonth}>
                <td>
                  {i === comparison.sensitivity.length - 1 && r.restoredFromMonth === 1
                    ? 'Never cut'
                    : `Month ${r.restoredFromMonth}`}
                </td>
                <td>{r.homeMonth === null ? '—' : `Month ${r.homeMonth}`}</td>
                <td>
                  {r.topUpDoneMonth === null
                    ? '—'
                    : `Month ${r.topUpDoneMonth} (${r.topUpMonthCount} mo)`}
                </td>
                <td>{i === 0 ? '—' : effects.join('; ') || '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Fig({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.figure}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
