import { proposalsFrom } from '@/components/advisor/advisor-bridge';
import {
  EMERGENCY_SCRIPT,
  GOLDEN_SCRIPT,
  RETIREMENT_SCRIPT,
  scriptedTurn,
  type JOURNEY_SCRIPTS,
} from '@/lib/advisor/script';
import { balanceOf, proposeScenario } from '@/lib/advisor/intent-effects';
import { activeComparison } from '@/lib/state/compare';
import { emptyAppState, type AppState } from '@/lib/state/contracts';
import { derive } from '@/lib/state/derive';
import type { AppAction } from '@/lib/state/reducer';
import { play } from './harness';

/**
 * Starting points built by the same clicks a person makes in the guided journeys: the first
 * two scripted messages, "Looks right" after each, then (optionally) Choose and Accept. These
 * are fixtures, not part of what is evaluated; every figure is fictional.
 */
const NOW = new Date('2026-11-02T12:00:00Z');

function discovery(script: (typeof JOURNEY_SCRIPTS)['home'], steps = 2): AppState {
  let app = play(emptyAppState(), { type: 'consent', fictionalOnly: true });
  let n = 0;
  const letter = (k: number) => String.fromCharCode(97 + k);
  const id = (p: string) => {
    const k = n++;
    return `${p}_start${k < 26 ? letter(k) : letter(Math.floor(k / 26) - 1) + letter(k % 26)}`;
  };
  for (const [i, s] of script.slice(0, steps).entries()) {
    const turn = scriptedTurn(s.message, `turn_start${'abcd'[i]}`)!;
    const p = proposalsFrom(turn, s.message, NOW, app.goals, id);
    app = play(
      app,
      { type: 'proposeFacts', facts: p.facts },
      ...p.goals.map((goal): AppAction => ({ type: 'upsertGoal', goal })),
    );
    app = play(
      app,
      {
        type: 'confirmFacts',
        ids: app.ledger.filter((f) => f.status === 'provisional').map((f) => f.id),
      },
      {
        type: 'confirmGoals',
        ids: [
          ...app.goals.filter((g) => g.status === 'provisional').map((g) => g.id),
          ...app.goalRevisions.map((g) => g.id),
        ],
      },
    );
  }
  return app;
}

function choose(app: AppState, optionId: string, accept: boolean): AppState {
  const d = derive(app);
  const comparison = activeComparison(app, d)!;
  const actions: AppAction[] = [];
  if (!proposeScenario(comparison, optionId, d.findings, (a) => actions.push(a)))
    throw new Error(`cannot choose ${optionId}`);
  app = play(app, ...actions);
  if (!accept) return app;
  return play(
    app,
    ...app.actions
      .filter((a) => a.decision === 'proposed')
      .map((a): AppAction => ({ type: 'decide', id: a.id, decision: 'accepted' })),
  );
}

/** $8,500 take-home, $6,200 spending, $12,000 emergency savings, $1,500 planned savings. */
export const emergencyConfirmed = () => discovery(EMERGENCY_SCRIPT);
/** The recommended $1,500 a month into emergency savings, proposed but not accepted. */
export const emergencyProposed = () => choose(discovery(EMERGENCY_SCRIPT), 'planned', false);
/** The same plan, accepted. */
export const emergencyAccepted = () => choose(discovery(EMERGENCY_SCRIPT), 'planned', true);
/** Retirement: $90,000 invested, $100,000 a year lifestyle, same cash flow. */
export const retirementConfirmed = () => discovery(RETIREMENT_SCRIPT);
/**
 * The home journey after its four discovery messages, all confirmed: the $60,000 home goal with
 * its details, so the home options (A to D) are ready. No option chosen.
 */
export const homeConfirmed = () => discovery(GOLDEN_SCRIPT, 4);
/** $1,500 a month into investments, accepted. */
export const retirementAccepted = () =>
  choose(discovery(RETIREMENT_SCRIPT), 'invest-planned', true);

/** Accepts the named proposed steps (the browser's "Accept" on each). */
const acceptSteps = (app: AppState, ids: readonly string[]) =>
  play(app, ...ids.map((id): AppAction => ({ type: 'decide', id, decision: 'accepted' })));

/** A reported contribution, prepared against the balance the person saw (as the Plan form does). */
const reported = (app: AppState, id: string, amountCents: number, operationId: string) =>
  play(app, {
    type: 'reportContribution',
    id,
    amountCents,
    operationId,
    expectedBalanceCents: balanceOf(app, id),
  });

/**
 * The guided journeys' final documents, as the browser journeys end them (S3.4): the accepted
 * plan plus the reported progress. Emergency: $1,500 reported into savings.
 */
export const emergencyReported = () =>
  reported(emergencyAccepted(), 'planned:reserve', 150_000, 'op_final_emergency');
/** Retirement: $18,000 reported into investments. */
export const retirementReported = () => {
  const app = retirementAccepted();
  const step = app.actions.find((a) => a.decision === 'accepted' && a.kind === 'contribution')!;
  return reported(app, step.id, 1_800_000, 'op_final_retirement');
};
/** Home (golden): option C, its five required steps accepted, the cut started, $2,000 reported. */
export const homeReported = () => {
  let app = choose(homeConfirmed(), 'C', false);
  app = acceptSteps(app, [
    'C:cut:discretionaryTravelSpending',
    'C:reserve',
    'C:goal:goal:home',
    'C:info:debtInterestRate',
    'C:topup',
  ]);
  app = play(app, { type: 'reportStarted', id: 'C:cut:discretionaryTravelSpending' });
  return reported(app, 'C:reserve', 200_000, 'op_final_home');
};
