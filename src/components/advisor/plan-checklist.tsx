'use client';
import { useState } from 'react';
import { balanceOf, draftActions } from '@/lib/advisor/intent-effects';
import { FIELD_SPECS, type FactField, type Period } from '@/lib/profile/facts';
import type { AppState } from '@/lib/state/contracts';
import { letterId, type AppAction } from '@/lib/state/reducer';
import { TEST_IDS } from '@/lib/testids';
import styles from './advisor.module.css';
import { fieldLabel } from './labels';
import { NOT_VERIFIED, type ActionItem, type PlanModel } from './plan-model';
import { parseDollars } from './quick-numbers';

type Spec =
  | { kind: 'flow'; canonical: 'monthly' | 'annual'; positive?: true }
  | { kind: 'balance' }
  | { kind: 'count'; min: number; max: number; integer: boolean; exclusiveMin?: true }
  | { kind: 'percent'; max: number }
  | { kind: 'choice'; values: readonly string[] };
const specOf = (f: FactField) => FIELD_SPECS[f] as Spec;

/** The unit an information answer is entered in, from the field's own spec. */
export function answerUnit(field: FactField): string {
  const spec = specOf(field);
  if (spec.kind === 'percent') return '%';
  if (spec.kind === 'flow') return spec.canonical === 'annual' ? '$ per year' : '$ per month';
  if (spec.kind === 'balance') return '$';
  if (spec.kind === 'count') return 'number';
  return 'choose one';
}

/** Parses an information answer in the field's own units; nothing is guessed. */
export function parseAnswer(
  field: FactField,
  raw: string,
): { value: number | string; period?: Period } | { error: string } {
  const spec = specOf(field);
  const text = raw.trim();
  if (!text) return { error: 'Enter a value first.' };
  if (spec.kind === 'choice')
    return spec.values.includes(text) ? { value: text } : { error: 'Choose one of the options.' };
  if (spec.kind === 'flow' || spec.kind === 'balance') {
    const cents = parseDollars(text);
    if (cents === null) return { error: 'Enter a dollar amount, like 100000.' };
    if (spec.kind === 'flow' && spec.positive && cents === 0)
      return { error: 'Enter an amount above $0.' };
    return spec.kind === 'flow' ? { value: cents, period: spec.canonical } : { value: cents };
  }
  const n = Number(text.replace(/%$/, ''));
  if (!Number.isFinite(n)) return { error: 'Enter a number.' };
  if (spec.kind === 'percent')
    return n >= 0 && n <= spec.max
      ? { value: n }
      : { error: `Enter a rate between 0 and ${spec.max}.` };
  const okMin = spec.exclusiveMin ? n > spec.min : n >= spec.min;
  if (!okMin || n > spec.max || (spec.integer && !Number.isInteger(n)))
    return { error: `Enter a number from ${spec.min} to ${spec.max}.` };
  return { value: n };
}

/**
 * S7–S8: proposed steps to accept one by one (the optional one unselected), then Next up /
 * Waiting / Done. Dependencies sequence the plan but never block a report.
 */
export function PlanChecklist({
  app,
  model,
  dispatch,
}: {
  app: AppState;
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
            <ActionCard key={i.action.id} app={app} item={i} dispatch={dispatch} />
          ))}
        </section>
      )}
      {groups.map(
        (g) =>
          g.items.length > 0 && (
            <section key={g.title} className={styles.group} aria-label={g.title}>
              <h3>{g.title}</h3>
              {g.items.map((i) => (
                <ActionCard key={i.action.id} app={app} item={i} dispatch={dispatch} />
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

function ActionCard({
  app,
  item,
  dispatch,
}: {
  app: AppState;
  item: ActionItem;
  dispatch: (a: AppAction) => void;
}) {
  const { action: a, view } = item;
  const [amount, setAmount] = useState('');
  // The balance the person saw when they started this report. A report is judged against it,
  // so a balance confirmed in the chat meanwhile (which may already include this money) voids it.
  const [prepared, setPrepared] = useState<{ balanceCents: number | null } | null>(null);
  const [error, setError] = useState('');
  // Fixed before submission: a repeated submit of the same form carries the same id and is
  // rejected by the store; the next, intentional contribution gets a new id.
  const [operationId, setOperationId] = useState(() => letterId('report'));
  const accepted = view.decision === 'accepted';
  const proposed = view.decision === 'proposed';

  function enterAmount(value: string) {
    setAmount(value);
    if (!value.trim()) setPrepared(null);
    else if (!prepared) setPrepared({ balanceCents: balanceOf(app, a.id) });
  }

  function report() {
    const cents = parseDollars(amount);
    if (cents === null || cents === 0) return setError('Enter an amount above $0.');
    // The same boundary as the chat's report card: one validation, one reducer action.
    const actions = draftActions(
      {
        kind: 'report',
        stepId: a.id,
        amountCents: cents,
        operationId,
        balanceCents: prepared ? prepared.balanceCents : balanceOf(app, a.id),
      },
      app,
    );
    setAmount('');
    setPrepared(null);
    setOperationId(letterId('report'));
    if (typeof actions === 'string') return setError(actions);
    setError('');
    for (const action of actions) dispatch(action);
  }

  function answer() {
    const field = item.asks;
    if (!field) return;
    const parsed = parseAnswer(field, amount);
    if ('error' in parsed) return setError(parsed.error);
    setError('');
    if (proposed) dispatch({ type: 'decide', id: a.id, decision: 'accepted' });
    // One store operation: the fact is saved and confirmed first, then the step is marked done.
    dispatch({ type: 'answerInformation', id: a.id, ...parsed });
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
              onChange={(e) => enterAmount(e.target.value)}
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
            {fieldLabel(item.asks)[0].toUpperCase() + fieldLabel(item.asks).slice(1)} (
            {answerUnit(item.asks)})
            {specOf(item.asks).kind === 'choice' ? (
              <select value={amount} onChange={(e) => setAmount(e.target.value)}>
                <option value="">Choose…</option>
                {(specOf(item.asks) as { values: readonly string[] }).values.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
            ) : (
              <input
                inputMode="decimal"
                value={amount}
                data-field={item.asks}
                onChange={(e) => setAmount(e.target.value)}
              />
            )}
          </label>
          <button className={styles.button}>{proposed ? 'Accept and save' : 'Save'}</button>
        </form>
      )}
      {error && <p className={styles.reason}>{error}</p>}
    </article>
  );
}
