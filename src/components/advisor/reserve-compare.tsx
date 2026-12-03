'use client';
import { useState } from 'react';
import { money } from '@/components/format';
import type { FinancialFact } from '@/lib/profile/facts';
import type { ReserveComparison, ReserveOption, ScenarioRow } from '@/lib/state/compare';
import { TEST_IDS } from '@/lib/testids';
import styles from './advisor.module.css';
import { HowCalculated } from './how-calculated';
import { parseDollars } from './quick-numbers';

const reached = (m: number | null) =>
  m === null
    ? 'Not reached'
    : m === 0
      ? 'Already there'
      : m === 1
        ? 'In 1 month'
        : `In ${m} months`;

/**
 * The recommendation in words, from the engine's figures only. With no recommendation the
 * advisor asks for an amount instead of choosing one.
 */
function advice(c: ReserveComparison): string {
  const planned = c.options.find((o) => o.recommended && o.reachedMonth !== null);
  if (planned && planned.reachedMonth !== null) {
    const all = c.options.find((o) => o.id === 'all' && o.reachedMonth !== null);
    const sooner =
      all && planned.reachedMonth !== null && all.reachedMonth! < planned.reachedMonth
        ? ` Putting all ${money(all.monthlyCents)} toward it would get there in ${all.reachedMonth} months, ${planned.reachedMonth - all.reachedMonth!} sooner, but would leave nothing available for other goals.`
        : '';
    return `Recommended: your planned ${money(planned.monthlyCents)} a month. It reaches the ${money(c.targetCents)} target in ${planned.reachedMonth} months and keeps ${money(planned.keepsCents)} a month available for other goals.${sooner}`;
  }
  switch (c.noRecommendation) {
    case 'exceeds_available':
      return `Your planned monthly savings are more than the ${money(c.availableCents)} you have available to save, so I won’t suggest them. How much would you like to put toward emergency savings each month?`;
    case 'committed_elsewhere':
      return 'Your planned monthly savings already go to another plan step. How much would you like to put toward emergency savings each month?';
    default:
      return 'You haven’t confirmed planned monthly savings yet. How much would you like to put toward emergency savings each month?';
  }
}

/** E1: emergency-savings options with a recommendation, alternatives and a custom amount. */
export function ReserveCompare({
  comparison: c,
  selectedId,
  ledger,
  onChoose,
  onCustom,
}: {
  comparison: ReserveComparison;
  selectedId?: string;
  ledger: readonly FinancialFact[];
  onChoose: (row: ScenarioRow) => void;
  onCustom: (monthlyCents: number) => void;
}) {
  const [amount, setAmount] = useState('');
  const [error, setError] = useState('');
  if (c.shortfallCents === 0)
    return (
      <p className={styles.muted}>
        Your emergency savings of {money(c.reserveCents)} already meet the {money(c.targetCents)}{' '}
        target, so there is nothing more to plan here.
      </p>
    );
  return (
    <div className={styles.scenarios}>
      <p>
        You have {money(c.reserveCents)} of a {money(c.targetCents)} target ({c.targetMonths} months
        of your hard-month budget), so {money(c.shortfallCents)} is still needed.{' '}
        {money(c.availableCents)} a month is available to save.
      </p>
      <p
        className={c.recommendedId ? styles.recommendation : styles.needs}
        data-testid={TEST_IDS.reserveRecommendation}
      >
        {advice(c)}
      </p>
      {c.options.map((o) => (
        <OptionCard
          key={o.id}
          option={o}
          row={c.rows.find((r) => r.scenario.id === o.id)!}
          available={c.availableCents}
          selected={o.id === selectedId}
          ledger={ledger}
          onChoose={onChoose}
        />
      ))}
      <form
        className={styles.fields}
        onSubmit={(e) => {
          e.preventDefault();
          const cents = parseDollars(amount.trim());
          if (cents === null || cents <= 0) return setError('Enter a monthly amount above $0.');
          setError('');
          onCustom(cents);
          setAmount('');
        }}
      >
        <label className={styles.field}>
          Another monthly amount ($)
          <input
            inputMode="decimal"
            value={amount}
            data-testid={TEST_IDS.reserveCustomInput}
            onChange={(e) => setAmount(e.target.value)}
          />
        </label>
        <div className={styles.row}>
          <button className={styles.button} data-testid={TEST_IDS.reserveCustomSubmit}>
            See this amount
          </button>
        </div>
        {error && <p className={styles.reason}>{error}</p>}
      </form>
      <p className={styles.muted}>
        Simulated month by month from your numbers: income and spending stay the same, with no
        interest or returns. Nothing is set aside until you accept a plan step.
      </p>
    </div>
  );
}

function OptionCard({
  option: o,
  row,
  available,
  selected,
  ledger,
  onChoose,
}: {
  option: ReserveOption;
  row: ScenarioRow;
  available: number;
  selected: boolean;
  ledger: readonly FinancialFact[];
  onChoose: (row: ScenarioRow) => void;
}) {
  const { scenario, outcome } = row;
  return (
    <section
      className={styles.scenario}
      data-testid={TEST_IDS.scenarioCard}
      data-scenario={scenario.id}
      data-selected={selected}
      aria-labelledby={`scenario-${scenario.id}`}
    >
      <h3 id={`scenario-${scenario.id}`}>
        {scenario.label}
        {o.recommended && <span className={styles.reported}>Recommended</span>}
      </h3>
      {outcome.status === 'invalid' ? (
        <p className={styles.reason}>
          That is more than the {money(available)} you have available to save each month.
        </p>
      ) : outcome.status === 'blocked' || outcome.status === 'unavailable' ? (
        <p className={styles.reason}>This amount would not reach the target.</p>
      ) : (
        <>
          <div className={styles.figures}>
            <div className={styles.figure}>
              <span>Target reached</span>
              <strong>{reached(o.reachedMonth)}</strong>
            </div>
            <div className={styles.figure}>
              <span>Still available each month</span>
              <strong>{money(o.keepsCents)}</strong>
            </div>
          </div>
          <HowCalculated trace={outcome.result.trace} ledger={ledger} />
          <div className={styles.row}>
            <button
              type="button"
              className={selected ? styles.button : styles.primary}
              data-testid={TEST_IDS.scenarioChoose}
              onClick={() => onChoose(row)}
            >
              {selected ? 'Chosen — rebuild plan' : 'Choose this amount'}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
