'use client';
import { useState } from 'react';
import { amount, type Goal } from './goals';
import { money } from '@/components/format';
import styles from './prototype.module.css';
export function GoalDiscovery({
  goals,
  onConfirm,
  onContinue,
  onRemove,
}: {
  goals: Goal[];
  onConfirm: (goal: Goal) => void;
  onContinue: () => void;
  onRemove: (index: number) => void;
}) {
  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [target, setTarget] = useState('');
  const [saved, setSaved] = useState('');
  const [error, setError] = useState('');
  return (
    <section className={styles.goalDiscovery} aria-label="Goal discovery">
      <p className={styles.eyebrow}>WHAT ARE WE MAKING ROOM FOR?</p>
      {goals.map((g, i) => (
        <p key={i}>
          Confirmed fictional goal: <strong>{g.name}</strong> · {money(g.saved)} saved of{' '}
          {money(g.target)}. <button onClick={() => onRemove(i)}>Remove {g.name}</button>
        </p>
      ))}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          try {
            if (step === 0) {
              if (!name.trim() || name.trim().length > 80)
                throw new Error('Give your goal a short name.');
              setStep(1);
            } else if (step === 1) {
              if (amount(target) === 0) throw new Error('Choose a goal amount above zero.');
              setStep(2);
            } else {
              const s = amount(saved);
              if (s > amount(target))
                throw new Error('Saved amount must not exceed this goal target.');
              onConfirm({ name: name.trim(), target: amount(target), saved: s });
              setName('');
              setTarget('');
              setSaved('');
              setStep(0);
            }
            setError('');
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Check your answer.');
          }
        }}
      >
        <label>
          {step === 0
            ? 'What would you like your money to help you do?'
            : step === 1
              ? `About how much would ${name} cost?`
              : `How much is already set aside for ${name}?`}
          <input
            aria-label="Goal answer"
            list={step === 0 ? 'common-goals' : undefined}
            inputMode={step === 0 ? 'text' : 'decimal'}
            maxLength={step === 0 ? 80 : 14}
            value={step === 0 ? name : step === 1 ? target : saved}
            onChange={(e) => {
              if (step === 0) setName(e.target.value);
              else if (step === 1) setTarget(e.target.value);
              else setSaved(e.target.value);
              setError('');
            }}
          />
        </label>
        <datalist id="common-goals">
          {['Home purchase', 'Education', 'Travel', 'Vehicle', 'Retirement'].map((n) => (
            <option key={n} value={n} />
          ))}
        </datalist>
        <p className={styles.caption}>
          {step === 0
            ? 'Home, education, travel, a vehicle, retirement—or something entirely your own.'
            : step === 2
              ? `Review: ${name}, target ${money(amount(target))}. Use separate savings, not emergency cash or investments already counted. Zero is fine.`
              : 'An estimate is fine. We will review it before using it.'}
        </p>
        <button className={styles.primary}>
          {step === 2 ? 'Confirm fictional goal' : 'Next question →'}
        </button>
        {step > 0 && (
          <button type="button" onClick={() => setStep(step - 1)}>
            Back
          </button>
        )}
      </form>
      {error && <p role="alert">{error}</p>}
      <button onClick={onContinue}>
        {goals.length ? 'Continue with these goals' : 'Start with my financial basics'}
      </button>
      <p className={styles.caption}>
        Goals share the money left after bills. They do not add layers to the pyramid. “Retirement”
        here is a separate cash goal; Work Optional models investments separately. No
        retirement-account recommendation.
      </p>
    </section>
  );
}
