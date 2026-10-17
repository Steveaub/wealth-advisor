'use client';
import { useState } from 'react';
import { money, months } from '@/components/format';
import type { FinancialProfile } from '@/lib/finance';
import {
  amount,
  allocationTotal,
  goalDuration,
  validateAllocation,
  type Allocation,
  type Goal,
} from './goals';
import styles from './prototype.module.css';
export function AllocationEditor({
  profile,
  goals,
  allocation,
  onChange,
  onRecommend,
}: {
  profile: FinancialProfile;
  goals: Goal[];
  allocation: Allocation;
  onChange: (a: Allocation) => void;
  onRecommend: () => void;
}) {
  const [error, setError] = useState('');
  function update(index: number, raw: string) {
    try {
      const value = amount(raw);
      const next = { ...allocation, goals: [...allocation.goals] };
      if (index === -1) next.reserve = value;
      else if (index === -2) next.investments = value;
      else next.goals[index] = value;
      onChange(validateAllocation(next, profile));
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Check the amount.');
    }
  }
  return (
    <details className={styles.answers}>
      <summary>Adjust the proposed monthly amounts</summary>
      <p>
        Our starting point: use your chosen split for Safety, then fund other goals in the order
        entered, up to each remaining target. Any rest goes to investments. Change the amounts to
        match what matters most to you.
      </p>
      <p>
        Current balances stay put: {money(profile.emergencySavingsCents)} emergency cash and{' '}
        {money(profile.eligibleInvestmentsCents)} investments. The amounts below are a what-if plan
        for future income, not current transfers.
      </p>
      <p>
        Monthly limit you chose: {money(profile.monthlySavingsCents)}. Proposed total:{' '}
        <strong data-testid="proposed-total">{money(allocationTotal(allocation))}</strong>. Reduce
        one amount before increasing another.
      </p>
      <label>
        Proposed monthly Safety
        <input
          type="number"
          min="0"
          step="0.01"
          value={allocation.reserve / 100}
          onChange={(e) => update(-1, e.target.value)}
        />
      </label>
      <label>
        Proposed monthly Work Optional
        <input
          type="number"
          min="0"
          step="0.01"
          value={allocation.investments / 100}
          onChange={(e) => update(-2, e.target.value)}
        />
      </label>
      {goals.map((g, i) => (
        <div key={i}>
          <label>
            Proposed monthly {g.name}
            <input
              type="number"
              min="0"
              step="0.01"
              value={allocation.goals[i] / 100}
              onChange={(e) => update(i, e.target.value)}
            />
          </label>
          <p>
            {g.name}: {money(g.saved)} currently saved of {money(g.target)}. Time at this proposed
            amount:{' '}
            {goalDuration(g, allocation.goals[i]) === null
              ? 'No monthly money assigned yet'
              : months(goalDuration(g, allocation.goals[i]))}
            . No growth or price changes assumed.
          </p>
        </div>
      ))}
      {error && <p role="alert">{error}</p>}
      <button
        onClick={() => {
          onRecommend();
          setError('');
        }}
      >
        Use suggested amounts again
      </button>
      <p className={styles.caption}>
        Other goals compete for this same monthly money. Funding one faster can delay your buffer or
        investing. No investment growth, interest or automatic goal rollover is assumed.
      </p>
    </details>
  );
}
