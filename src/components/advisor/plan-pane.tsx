'use client';
import { useState } from 'react';
import { money } from '@/components/format';
import { buildInvestmentPlan, buildPlan, type Finding } from '@/lib/advice/contracts';
import type { AppState } from '@/lib/state/contracts';
import {
  canChooseInvestment,
  planFindings,
  type Comparison,
  type ScenarioRow,
} from '@/lib/state/compare';
import type { Derived } from '@/lib/state/derive';
import { planStatus } from '@/lib/state/plan-status';
import type { AppAction } from '@/lib/state/reducer';
import { TEST_IDS } from '@/lib/testids';
import styles from './advisor.module.css';
import { PlanChecklist } from './plan-checklist';
import { needs } from './labels';
import { compareReady, findingText, planModel } from './plan-model';
import type { PictureModel } from './picture-model';
import { ReserveCompare } from './reserve-compare';
import { RetirementCompare } from './retirement-compare';
import { ScenarioCompare } from './scenario-compare';

const SEVERITY: Record<Finding['severity'], string> = {
  act_now: 'Act now',
  soon: 'Soon',
  consider: 'Consider',
};

function compareNeeds(c: Comparison | null, goalKinds: readonly string[]): string {
  if (!c)
    return goalKinds.includes('retirement')
      ? 'Needs: your investments, desired lifestyle, income and spending, confirmed'
      : goalKinds.length
        ? 'Needs: a confirmed home goal with its target, savings, target month and housing costs'
        : 'Needs: your income, spending and emergency savings, confirmed';
  if (c.kind === 'retirement') return 'No comparison is available yet';
  for (const r of c.rows) if (r.outcome.status === 'blocked') return needs(r.outcome.missing);
  return 'No comparison is available yet';
}

/**
 * Proposes the chosen scenario's plan (nothing accepted). Returns false when it cannot be built,
 * leaving state unchanged. Used by the Choose button and the advisor's propose_actions intent.
 */
export function proposeScenario(
  comparison: Comparison,
  scenarioId: string,
  findings: Derived['findings'],
  dispatch: (a: AppAction) => void,
): boolean {
  if (comparison.kind === 'retirement') {
    const scenario = comparison.scenarios.find((s) => s.id === scenarioId);
    if (!scenario || !canChooseInvestment(comparison, scenarioId)) return false;
    dispatch({ type: 'setScenarios', scenarios: comparison.scenarios });
    dispatch({ type: 'selectScenario', id: scenario.id });
    dispatch({ type: 'proposePlan', actions: buildInvestmentPlan(scenario, comparison) });
    return true;
  }
  const row = comparison.rows.find((r) => r.scenario.id === scenarioId);
  if (row?.outcome.status !== 'ready') return false;
  let actions;
  try {
    actions = buildPlan(row.scenario, row.outcome.result, planFindings(comparison, findings));
  } catch {
    return false;
  }
  dispatch({ type: 'setScenarios', scenarios: comparison.rows.map((r) => r.scenario) });
  dispatch({ type: 'selectScenario', id: row.scenario.id });
  dispatch({ type: 'proposePlan', actions });
  return true;
}

/** S5–S8: options in engine order, the A–D comparison, then the checklist for the chosen one. */
export function PlanPane({
  app,
  derived,
  model,
  comparison,
  open,
  onOpen,
  onCustomAmount,
  dispatch,
}: {
  app: AppState;
  derived: Derived;
  model: PictureModel;
  comparison: Comparison | null;
  /** Controlled, so the advisor's compare intent can open it. */
  open: boolean;
  onOpen: (open: boolean) => void;
  /** Adds an option at a monthly amount the person typed. */
  onCustomAmount: (monthlyCents: number) => void;
  dispatch: (a: AppAction) => void;
}) {
  const [error, setError] = useState('');
  const home =
    comparison?.kind === 'home' ? app.goals.find((g) => g.id === comparison.goalId) : undefined;
  const chosen = app.scenarios.find((s) => s.id === app.selectedScenarioId);
  const status = planStatus(app, comparison, derived.findings, derived.inputs);
  const preliminaryInputs =
    comparison?.kind === 'retirement'
      ? comparison.inputsBasis === 'preliminary'
      : comparison?.rows.some(
          (r) => r.outcome.status === 'ready' && r.outcome.result.inputsBasis === 'preliminary',
        );

  function choose(scenarioId: string) {
    if (!comparison || !proposeScenario(comparison, scenarioId, derived.findings, dispatch))
      return setError('That plan could not be built; nothing was changed.');
    setError('');
    onOpen(false);
  }

  return (
    <>
      {model.goals.map((g) => (
        <p key={g.id}>
          <strong>{g.name}:</strong> {g.verdict ?? g.needs}
        </p>
      ))}
      {derived.findings.length > 0 ? (
        <ol className={styles.list} aria-label="What we noticed">
          {derived.findings.map((f) => (
            <li key={f.id}>
              <span className={styles.tag}>{SEVERITY[f.severity]}</span> {findingText(f)}
            </li>
          ))}
        </ol>
      ) : (
        <p className={styles.muted}>
          Options appear once your numbers, a goal and planned monthly savings are confirmed.
        </p>
      )}
      <div className={styles.row}>
        <button
          type="button"
          className={styles.button}
          data-testid={TEST_IDS.compareOpen}
          aria-expanded={open}
          onClick={() => onOpen(!open)}
        >
          {open ? 'Hide options' : 'Compare options'}
        </button>
      </div>
      {open &&
        (comparison && compareReady(comparison) ? (
          <>
            {app.actions.length > 0 && (
              <p className={styles.muted}>Choosing a scenario replaces the current plan.</p>
            )}
            {preliminaryInputs && (
              <p className={styles.tag}>
                Preliminary — these comparisons use unconfirmed or estimated numbers.
              </p>
            )}
            {comparison.kind === 'reserve' ? (
              <ReserveCompare
                comparison={comparison}
                selectedId={app.selectedScenarioId}
                ledger={app.ledger}
                onChoose={(row: ScenarioRow) => choose(row.scenario.id)}
                onCustom={onCustomAmount}
              />
            ) : comparison.kind === 'retirement' ? (
              <RetirementCompare
                comparison={comparison}
                selectedId={app.selectedScenarioId}
                onChoose={choose}
                onCustom={onCustomAmount}
              />
            ) : (
              <ScenarioCompare
                comparison={comparison}
                selectedId={app.selectedScenarioId}
                goalTargetCents={home?.targetCents ?? null}
                travelCents={derived.inputs.cashflow.travelCents}
                ledger={app.ledger}
                onChoose={(row: ScenarioRow) => choose(row.scenario.id)}
              />
            )}
          </>
        ) : (
          <p className={styles.needs}>
            {compareNeeds(
              comparison,
              app.goals.filter((g) => g.status !== 'discarded').map((g) => g.kind),
            )}
          </p>
        ))}
      {error && <p className={styles.reason}>{error}</p>}
      {app.actions.length > 0 && (
        <>
          <h3>
            Your plan
            {comparison?.kind === 'reserve' && chosen?.levers.monthlySetAsideCents
              ? `: ${money(chosen.levers.monthlySetAsideCents)} a month to emergency savings`
              : comparison?.kind === 'retirement' && chosen?.levers.monthlySetAsideCents
                ? `: invest ${money(chosen.levers.monthlySetAsideCents)} a month`
                : app.selectedScenarioId
                  ? ` (scenario ${app.selectedScenarioId})`
                  : ''}
          </h3>
          {status.status === 'complete' && (
            <p className={styles.muted} data-plan-status="complete">
              {status.text}
            </p>
          )}
          {status.status !== 'current' && status.status !== 'complete' && (
            <div className={styles.card} role="alert" data-plan-status={status.status}>
              <p className={styles.reason}>{status.text}</p>
              {status.status === 'changed' && comparison && app.selectedScenarioId ? (
                <button
                  type="button"
                  className={styles.button}
                  onClick={() => choose(app.selectedScenarioId!)}
                >
                  Review the updated plan
                </button>
              ) : (
                <button type="button" className={styles.button} onClick={() => onOpen(true)}>
                  Compare options
                </button>
              )}
            </div>
          )}
          <PlanChecklist model={planModel(app, derived)} dispatch={dispatch} />
        </>
      )}
    </>
  );
}
