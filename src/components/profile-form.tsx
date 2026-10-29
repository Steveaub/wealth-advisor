'use client';

import { useState } from 'react';
import { calculateDashboard, financialProfileSchema, type FinancialProfile } from '@/lib/finance';

type NumericKey = {
  [K in keyof FinancialProfile]-?: FinancialProfile[K] extends number ? K : never;
}[keyof FinancialProfile];
const fields: {
  key: NumericKey;
  label: string;
  kind?: 'rate' | 'fraction' | 'number';
  hint?: string;
}[] = [
  { key: 'annualCurrentSpendingCents', label: 'Current annual lifestyle ($)' },
  { key: 'annualDesiredSpendingCents', label: 'Desired annual lifestyle ($)' },
  {
    key: 'eligibleInvestmentsCents',
    label: 'Eligible investments ($)',
    hint: 'Exclude emergency cash, restricted or inaccessible assets.',
  },
  { key: 'emergencySavingsCents', label: 'Emergency cash ($)' },
  { key: 'monthlyIncomeCents', label: 'Monthly take-home income ($)' },
  { key: 'monthlyEssentialsCents', label: 'Monthly essentials ($)' },
  {
    key: 'monthlyCommittedCents',
    label: 'Other monthly commitments ($)',
    hint: 'Include required debt payments; exclude amounts already in essentials.',
  },
  { key: 'monthlyDiningEntertainmentCents', label: 'Monthly dining and entertainment ($)' },
  { key: 'monthlyDiscretionaryTravelCents', label: 'Monthly discretionary travel ($)' },
  {
    key: 'monthlySavingsCents',
    label: 'Monthly available surplus ($)',
    hint: 'After all spending and obligations; not gross income.',
  },
  {
    key: 'upcomingCommitmentsCents',
    label: 'Upcoming known costs ($)',
    hint: 'Additional costs to earmark before new contributions.',
  },
  { key: 'debtCents', label: 'Outstanding debt ($)' },
  { key: 'emergencyTargetMonths', label: 'Chosen emergency target (months)', kind: 'number' },
  { key: 'withdrawalRate', label: 'Modeled withdrawal rate (%)', kind: 'rate' },
  {
    key: 'retainedDiningFraction',
    label: 'Dining retained in emergency budget (%)',
    kind: 'fraction',
  },
  { key: 'dependents', label: 'Dependents', kind: 'number' },
];
export function ProfileForm({
  profile,
  onSave,
}: {
  profile: FinancialProfile;
  onSave: (profile: FinancialProfile) => void;
}) {
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      fields.map((f) => [
        f.key,
        String(
          f.kind === 'rate' || f.kind === 'fraction'
            ? profile[f.key] * 100
            : f.kind === 'number'
              ? profile[f.key]
              : profile[f.key] / 100,
        ),
      ]),
    ),
  );
  const [incomeType, setIncomeType] = useState<FinancialProfile['incomeType']>(profile.incomeType);
  const [error, setError] = useState('');
  function save(event: React.FormEvent) {
    event.preventDefault();
    const next: Record<string, unknown> = { ...profile, source: 'manual', incomeType };
    for (const f of fields) {
      if (!draft[f.key].trim()) {
        setError(`${f.label} is required.`);
        return;
      }
      const n = Number(draft[f.key]);
      next[f.key] =
        f.kind === 'rate' || f.kind === 'fraction'
          ? n / 100
          : f.kind === 'number'
            ? n
            : Math.round(n * 100);
    }
    const parsed = financialProfileSchema.safeParse(next);
    if (!parsed.success) {
      setError(
        'Check your inputs: ' +
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      );
      return;
    }
    try {
      calculateDashboard(parsed.data);
    } catch {
      setError(
        'These amounts exceed the model’s supported range. Use smaller hypothetical values.',
      );
      return;
    }
    const expenses =
      parsed.data.monthlyEssentialsCents +
      parsed.data.monthlyCommittedCents +
      parsed.data.monthlyDiningEntertainmentCents +
      parsed.data.monthlyDiscretionaryTravelCents;
    if (parsed.data.monthlySavingsCents > Math.max(0, parsed.data.monthlyIncomeCents - expenses)) {
      setError(
        'Available surplus exceeds take-home income after the listed expenses. Adjust income, costs, or surplus.',
      );
      return;
    }
    setError('');
    onSave(parsed.data);
  }
  return (
    <form className="card profile-form" onSubmit={save}>
      <div className="form-grid">
        {fields.map((f) => (
          <label key={f.key}>
            {f.label}
            <input
              aria-label={f.label}
              type="number"
              step={f.kind === 'number' ? '1' : '0.01'}
              value={draft[f.key]}
              min="0"
              max={f.kind === 'rate' || f.kind === 'fraction' ? 100 : undefined}
              required
              onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
            />
            {f.hint && <small className="muted">{f.hint}</small>}
          </label>
        ))}
        <label>
          Income pattern
          <select
            value={incomeType}
            onChange={(e) => setIncomeType(e.target.value as FinancialProfile['incomeType'])}
          >
            <option value="salary">Salary</option>
            <option value="variable">Commission / variable</option>
            <option value="seasonal">Seasonal</option>
            <option value="mixed">Mixed</option>
          </select>
        </label>
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <button className="button primary" type="submit">
        Save hypothetical profile
      </button>
      <span className="muted small form-note">
        Amounts stay in page memory. No profile is sent to a server.
      </span>
    </form>
  );
}
