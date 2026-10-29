'use client';
import { useState } from 'react';
import type { FactField } from '@/lib/profile/facts';
import type { AppAction } from '@/lib/state/reducer';
import { TEST_IDS } from '@/lib/testids';
import styles from './advisor.module.css';
import { fieldLabel } from './labels';
import { NOT_VERIFIED, type ActionItem, type PlanModel } from './plan-model';
import { parseDollars } from './quick-numbers';

/**
 * S7–S8: proposed steps to accept one by one (the optional one unselected), then Next up /
 * Waiting / Done. Dependencies sequence the plan but never block a report.
 */
export function PlanChecklist({
  model,
  dispatch,
}: {
  model: PlanModel;
  dispatch: (a: AppAction) => void;
}) {
  const required = model.proposed.filter((i) => !i.action.optional);
  const groups: { title: string; items: ActionItem[] }[] = [
    { title: 'Next up', items: model.nextUp },
    { title: 'Waiting', items: model.waiting },
    { title: 'Done', items: model.done },
  ];
  return (
    <div className={styles.group}>
      {model.proposed.length > 0 && (
        <section className={styles.group} aria-labelledby="proposed-title">
          <h3 id="proposed-title">Proposed steps</h3>
          <p className={styles.muted}>
            Nothing is part of your plan until you accept it. Optional steps start unselected.
          </p>
          {required.length > 1 && (
            <div className={styles.row}>
              <button
                type="button"
                className={styles.button}
                onClick={() =>
                  required.forEach((i) =>
                    dispatch({ type: 'decide', id: i.action.id, decision: 'accepted' }),
                  )
                }
              >
                Accept the {required.length} required steps
              </button>
            </div>
          )}
          {model.proposed.map((i) => (
            <ActionCard key={i.action.id} item={i} dispatch={dispatch} />
          ))}
        </section>
      )}
      {groups.map(
        (g) =>
          g.items.length > 0 && (
            <section key={g.title} className={styles.group} aria-label={g.title}>
              <h3>{g.title}</h3>
              {g.items.map((i) => (
                <ActionCard key={i.action.id} item={i} dispatch={dispatch} />
              ))}
            </section>
          ),
      )}
      <p className={styles.muted}>
        Reports are your own statements: nothing here moves money or checks a balance.
      </p>
    </div>
  );
}

function ActionCard({ item, dispatch }: { item: ActionItem; dispatch: (a: AppAction) => void }) {
  const { action: a, view } = item;
  const [amount, setAmount] = useState('');
  const [error, setError] = useState('');
  const accepted = view.decision === 'accepted';
  const proposed = view.decision === 'proposed';

  function report() {
    const cents = parseDollars(amount);
    if (cents === null || cents === 0) return setError('Enter an amount above $0.');
    setError('');
    if (proposed) dispatch({ type: 'decide', id: a.id, decision: 'accepted' });
    dispatch({ type: 'reportContribution', id: a.id, amountCents: cents });
    setAmount('');
  }

  function answer() {
    const field = item.asks;
    const n = Number(amount.trim().replace(/%$/, ''));
    if (!field || !amount.trim() || !Number.isFinite(n) || n < 0 || n > 100)
      return setError('Enter a rate between 0 and 100.');
    setError('');
    if (proposed) dispatch({ type: 'decide', id: a.id, decision: 'accepted' });
    dispatch({ type: 'recordManual', entries: [{ field: field as FactField, value: n }] });
    dispatch({ type: 'reportDone', id: a.id });
    setAmount('');
  }

  return (
    <article className={styles.action} data-testid={TEST_IDS.planAction} data-action={a.id}>
      <strong>{a.title}</strong>
      <span className={styles.status} data-testid={TEST_IDS.actionStatus}>
        {item.waitingFor ?? item.status}
      </span>
      {item.waitingFor && accepted && <span className={styles.muted}>{item.status}</span>}
      {item.badge && <span className={styles.reported}>{item.badge}</span>}
      <p className={styles.muted}>
        {item.months && !a.why.startsWith('Months') && `${item.months} · `}
        {a.why}
      </p>
      {item.progress && (
        <div>
          <progress value={item.progress.value} max={item.progress.max} aria-label="Progress" />{' '}
          {item.progress.now} / {item.progress.target}
          {item.progress.reported && (
            <span className={styles.reported} data-testid={TEST_IDS.provenanceBadge}>
              {NOT_VERIFIED}
            </span>
          )}
        </div>
      )}
      {item.log.length > 0 && (
        <ul className={styles.list}>
          {item.log.map((line, i) => (
            <li key={i} data-testid={TEST_IDS.provenanceBadge}>
              {line}
            </li>
          ))}
        </ul>
      )}
      <div className={styles.row}>
        {proposed && (
          <>
            <button
              type="button"
              className={styles.primary}
              data-testid={TEST_IDS.actionAccept}
              onClick={() => dispatch({ type: 'decide', id: a.id, decision: 'accepted' })}
            >
              {a.optional ? 'Add to plan' : 'Accept'}
            </button>
            <button
              type="button"
              className={styles.button}
              onClick={() => dispatch({ type: 'decide', id: a.id, decision: 'dismissed' })}
            >
              Not now
            </button>
          </>
        )}
        {accepted && item.canStart && (
          <button
            type="button"
            className={styles.button}
            data-testid={TEST_IDS.actionStarted}
            onClick={() => dispatch({ type: 'reportStarted', id: a.id })}
          >
            I’ve started
          </button>
        )}
        {accepted &&
          a.kind === 'spending_change' &&
          a.startReport &&
          !a.stopReport &&
          !a.doneReport && (
            <button
              type="button"
              className={styles.link}
              onClick={() => dispatch({ type: 'reportStopped', id: a.id })}
            >
              I stopped early
            </button>
          )}
        {accepted && a.kind === 'one_time' && !a.doneReport && (
          <button
            type="button"
            className={styles.button}
            onClick={() => dispatch({ type: 'reportDone', id: a.id })}
          >
            Done
          </button>
        )}
      </div>
      {item.canReportAmount && view.decision !== 'dismissed' && (
        <form
          className={styles.row}
          onSubmit={(e) => {
            e.preventDefault();
            report();
          }}
        >
          <label className={styles.field}>
            Amount you moved ($)
            <input
              inputMode="decimal"
              value={amount}
              data-testid={TEST_IDS.actionReportAmount}
              onChange={(e) => setAmount(e.target.value)}
            />
          </label>
          <button className={styles.button} data-testid={TEST_IDS.actionReport}>
            {proposed ? 'Accept and report' : 'Report'}
          </button>
        </form>
      )}
      {item.asks && !a.doneReport && view.decision !== 'dismissed' && (
        <form
          className={styles.row}
          onSubmit={(e) => {
            e.preventDefault();
            answer();
          }}
        >
          <label className={styles.field}>
            {fieldLabel(item.asks)[0].toUpperCase() + fieldLabel(item.asks).slice(1)} (%)
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
          <button className={styles.button}>{proposed ? 'Accept and save' : 'Save'}</button>
        </form>
      )}
      {error && <p className={styles.reason}>{error}</p>}
    </article>
  );
}
