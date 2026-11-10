import { buildInvestmentPlan, buildPlan, type Finding } from '@/lib/advice/contracts';
import { BALANCE_CHANGED, bucketBalance } from '@/lib/actions/reports';
import type { AppState } from '@/lib/state/contracts';
import { canChooseInvestment, planFindings, type Comparison } from '@/lib/state/compare';
import type { AppAction } from '@/lib/state/reducer';
import type { AdvisorTurn } from './contracts';

/**
 * What the advisor's intents and confirmation cards do, as plain data. The advisor shell applies
 * these effects to its view state and store; the conversation evaluation applies the very same
 * effects headlessly, so the two can never drift apart. Nothing here accepts or reports anything:
 * only `draftActions`, run when the person clicks a card, returns plan decisions.
 */

/**
 * A step the advisor asked the person to accept, or a contribution they described. Nothing
 * changes until they click; the operation id is fixed when the card appears, so a repeated
 * click can never count a contribution twice.
 */
export type Draft =
  | { kind: 'accept'; stepId: string }
  | {
      kind: 'report';
      stepId: string;
      amountCents: number;
      operationId: string;
      /**
       * The bucket's balance when the report was prepared: when the card appeared, or when the
       * person started typing in the Plan form. A changed balance voids the report.
       */
      balanceCents: number | null;
    }
  /** Choosing an option while steps are accepted would replace them: asked, never assumed. */
  | { kind: 'replace'; optionId: string; label: string };

export type Tab = 'chat' | 'picture' | 'plan';

export type Effect =
  | { kind: 'dispatch'; action: AppAction }
  | { kind: 'tab'; tab: Tab }
  | { kind: 'planAsked' }
  | { kind: 'compareOpen'; open: boolean }
  | { kind: 'customAmount'; cents: number }
  | { kind: 'draft'; draft: Draft };

/** The Plan view's Choose: proposes the option's steps; false when it cannot be built. */
export function proposeScenario(
  comparison: Comparison,
  scenarioId: string,
  findings: readonly Finding[],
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

/** An option's label in the comparison, or null when it is not there. */
export function optionLabel(comparison: Comparison | null, id: string): string | null {
  if (!comparison) return null;
  const scenarios =
    comparison.kind === 'retirement'
      ? comparison.scenarios
      : comparison.rows.map((r) => r.scenario);
  return scenarios.find((s) => s.id === id)?.label ?? null;
}

const showPlan: Effect[] = [{ kind: 'planAsked' }, { kind: 'tab', tab: 'plan' }];

/** Advisor intents only move the view or propose a plan; nothing is accepted for the person. */
export function intentEffects(
  intents: AdvisorTurn['intents'],
  view: {
    app: AppState;
    comparison: Comparison | null;
    findings: readonly Finding[];
    newOperationId: () => string;
  },
): Effect[] {
  const { app, comparison } = view;
  const effects: Effect[] = [];
  for (const intent of intents) {
    if (intent.type === 'show')
      effects.push(
        ...(intent.view === 'plan' ? showPlan : [{ kind: 'tab', tab: 'picture' } as const]),
      );
    if (intent.type === 'compare') effects.push({ kind: 'compareOpen', open: true }, ...showPlan);
    // An explicit request reveals Plan even when the proposal cannot be built yet, so its
    // missing-input guidance is shown instead of leaving the person on Chat.
    if (intent.type === 'propose_actions') {
      // Choosing replaces the plan, so with accepted steps the person is asked first, on a
      // card in the chat (the view stays on Chat so the card is seen, on a phone too).
      const label = optionLabel(comparison, intent.scenarioId);
      if (app.actions.some((a) => a.decision === 'accepted') && label) {
        effects.push(
          { kind: 'draft', draft: { kind: 'replace', optionId: intent.scenarioId, label } },
          { kind: 'tab', tab: 'chat' },
        );
        continue;
      }
      const proposed: AppAction[] = [];
      if (
        comparison &&
        proposeScenario(comparison, intent.scenarioId, view.findings, (a) => proposed.push(a))
      )
        effects.push(...proposed.map((action) => ({ kind: 'dispatch', action }) as const), {
          kind: 'compareOpen',
          open: false,
        });
      effects.push(...showPlan);
    }
    // A monthly amount the person named: shown as an option, exactly as if typed in Plan.
    if (intent.type === 'try_amount')
      effects.push(
        { kind: 'customAmount', cents: intent.monthlyCents },
        { kind: 'compareOpen', open: true },
        ...showPlan,
      );
    if (intent.type === 'draft_accept')
      effects.push({ kind: 'draft', draft: { kind: 'accept', stepId: intent.stepId } });
    if (intent.type === 'draft_report')
      effects.push({
        kind: 'draft',
        draft: {
          kind: 'report',
          stepId: intent.stepId,
          amountCents: intent.amountCents,
          // Fixed now, so repeated clicks on this card can never count twice.
          operationId: view.newOperationId(),
          balanceCents: balanceOf(app, intent.stepId),
        },
      });
  }
  return effects;
}

/** The balance of the bucket a step pays into, exactly as a report would read it. */
export function balanceOf(app: AppState, stepId: string): number | null {
  const bucket = app.actions.find((a) => a.id === stepId)?.targetBucket;
  return bucket ? bucketBalance(app, bucket) : null;
}

/**
 * What a click on an accept or report card's primary button, or a Plan-form report, does, re-read
 * from the person's own state at click time. A string is the message shown instead (nothing
 * changes). Every contribution report in the app is built here, so each carries the balance it
 * was prepared for and the reducer re-checks that balance in the same step that adds.
 */
export function draftActions(
  draft: Exclude<Draft, { kind: 'replace' }>,
  app: AppState,
): AppAction[] | string {
  const step = app.actions.find((a) => a.id === draft.stepId);
  if (!step) return 'That step is no longer in your plan.';
  if (draft.kind === 'accept' && step.decision !== 'proposed')
    return `“${step.title}” is ${step.decision === 'accepted' ? 'already in your plan' : 'not in your plan'}.`;
  if (draft.kind === 'report' && (step.kind !== 'contribution' || step.decision === 'dismissed'))
    return `“${step.title}” does not take a contribution.`;
  // A balance confirmed after the card appeared ("…are now $12,500") may already include this
  // money; adding it again would count it twice, whichever was confirmed first.
  if (draft.kind === 'report' && balanceOf(app, step.id) !== draft.balanceCents)
    return BALANCE_CHANGED;
  return [
    ...(step.decision === 'proposed'
      ? [{ type: 'decide', id: step.id, decision: 'accepted' } as const]
      : []),
    ...(draft.kind === 'report'
      ? [
          {
            type: 'reportContribution',
            id: step.id,
            amountCents: draft.amountCents,
            operationId: draft.operationId,
            // The reducer re-checks this atomically: the check above can be stale when clicks
            // are queued before a render.
            expectedBalanceCents: draft.balanceCents,
          } as const,
        ]
      : []),
  ];
}
