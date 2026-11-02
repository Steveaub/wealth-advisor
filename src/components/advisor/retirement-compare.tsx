'use client';
import { useState } from 'react';
import { money } from '@/components/format';
import {
  canChooseInvestment,
  type InvestOption,
  type RetirementComparison,
} from '@/lib/state/compare';
import { TEST_IDS } from '@/lib/testids';
import styles from './advisor.module.css';
import { oneDecimal } from './labels';
import { parseDollars } from './quick-numbers';

const coverage = (months: number) => `${oneDecimal(Math.min(12, months))} of 12 months per year`;

function plannedNote(c: RetirementComparison): string | null {
  switch (c.plannedMissing) {
    case 'exceeds_available':
      return `Your planned monthly savings are more than the ${money(c.availableCents)} you have available to save, so they aren’t offered. Choose an amount that fits.`;
    case 'committed_elsewhere':
      return 'Your planned monthly savings already go to another plan step. Choose how much to invest each month.';
    case 'no_planned_savings':
      return 'You haven’t confirmed planned monthly savings yet. Choose how much to invest each month.';
    default:
      return null;
  }
}

/**
 * R1: today's Lifestyle coverage and what each monthly amount would add, from calculateFreedom.
 * No growth, no forecast and no retirement date: each option shows the plain sum of twelve
 * months and the coverage that sum would add at the illustrative withdrawal rate.
 */
export function RetirementCompare({
  comparison: c,
  selectedId,
  onChoose,
  onCustom,
}: {
  comparison: RetirementComparison;
  selectedId?: string;
  onChoose: (scenarioId: string) => void;
  onCustom: (monthlyCents: number) => void;
}) {
  const [amount, setAmount] = useState('');
  const [error, setError] = useState('');
  const pct = `${Math.round(c.withdrawalRate * 1000) / 10}%`;
  const note = plannedNote(c);
  return (
    <div className={styles.scenarios}>
      <p data-testid={TEST_IDS.retirementSummary}>
        Your {money(c.investmentsCents)} of eligible investments could pay for{' '}
        {money(c.annualFundingCents)} a year at an illustrative {pct} withdrawal rate: Lifestyle
        coverage of {coverage(c.coverageMonths)} for a {money(c.annualSpendingCents)} lifestyle.{' '}
        {c.gapCents > 0
          ? `Covering the whole year would take ${money(c.targetPortfolioCents)}, so ${money(c.gapCents)} more would be needed.`
          : 'That covers the whole year.'}
      </p>
      <p className={styles.muted}>
        This is today’s coverage, not a forecast. Wealth Advisor doesn’t predict investment growth
        or a retirement date; {pct} is illustrative, not a guarantee, and taxes, inflation and
        market risk are not included.
      </p>
      {c.reserveShortfallCents !== null && c.reserveShortfallCents > 0 && (
        <p className={styles.pending}>
          Your emergency savings are {money(c.reserveShortfallCents)} below their target. Money you
          invest isn’t there for a hard month, so you could build emergency savings first.
        </p>
      )}
      {note && <p className={styles.needs}>{note}</p>}
      {c.inputsBasis === 'preliminary' && (
        <p className={styles.needs} data-testid={TEST_IDS.investConfirmFirst}>
          Confirm your numbers in the chat to choose an amount. Until then these figures are
          preliminary.
        </p>
      )}
      {c.options.map((o) => (
        <OptionCard
          key={o.id}
          option={o}
          label={c.scenarios.find((s) => s.id === o.id)!.label}
          available={c.availableCents}
          selected={o.id === selectedId}
          canChoose={canChooseInvestment(c, o.id)}
          onChoose={() => onChoose(o.id)}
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
            data-testid={TEST_IDS.investCustomInput}
            onChange={(e) => setAmount(e.target.value)}
          />
        </label>
        <div className={styles.row}>
          <button className={styles.button} data-testid={TEST_IDS.investCustomSubmit}>
            See this amount
          </button>
        </div>
        {error && <p className={styles.reason}>{error}</p>}
      </form>
    </div>
  );
}

function OptionCard({
  option: o,
  label,
  available,
  selected,
  canChoose,
  onChoose,
}: {
  option: InvestOption;
  label: string;
  available: number;
  selected: boolean;
  canChoose: boolean;
  onChoose: () => void;
}) {
  return (
    <section
      className={styles.scenario}
      data-testid={TEST_IDS.scenarioCard}
      data-scenario={o.id}
      data-selected={selected}
      aria-labelledby={`scenario-${o.id}`}
    >
      <h3 id={`scenario-${o.id}`}>{label}</h3>
      {!o.fits ? (
        <p className={styles.reason}>
          That is more than the {money(available)} you have available to save each month.
        </p>
      ) : (
        <>
          <div className={styles.figures}>
            <div className={styles.figure}>
              <span>Added over 12 months</span>
              <strong>{money(o.yearCents)}</strong>
            </div>
            <div className={styles.figure}>
              <span>Lifestyle coverage with that added</span>
              <strong>{coverage(o.coverageAfterYearMonths)}</strong>
            </div>
            <div className={styles.figure}>
              <span>Still available each month</span>
              <strong>{money(o.keepsCents)}</strong>
            </div>
          </div>
          <p className={styles.muted}>A plain sum of your contributions, before any growth.</p>
          {canChoose && (
            <div className={styles.row}>
              <button
                type="button"
                className={selected ? styles.button : styles.primary}
                data-testid={TEST_IDS.scenarioChoose}
                onClick={onChoose}
              >
                {selected ? 'Chosen — rebuild plan' : 'Choose this amount'}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
