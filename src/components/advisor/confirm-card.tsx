'use client';
import { useState } from 'react';
import { money } from '@/components/format';
import type { AppState } from '@/lib/state/contracts';
import type { AppAction } from '@/lib/state/reducer';
import { TEST_IDS } from '@/lib/testids';
import styles from './advisor.module.css';
import { NOT_VERIFIED, bucketName } from './plan-model';

/**
 * A step the advisor asked the person to accept, or a contribution they described. Nothing
 * changes until they click; the operation id is fixed when the card appears, so a repeated
 * click can never count a contribution twice.
 */
export type Draft =
  | { kind: 'accept'; stepId: string }
  | { kind: 'report'; stepId: string; amountCents: number; operationId: string }
  /** Choosing an option while steps are accepted would replace them: asked, never assumed. */
  | { kind: 'replace'; optionId: string; label: string };

/**
 * The confirmation card for a conversational request. It re-reads the step from the person's
 * own state at click time, so a stale or mistaken request can only show a message, and every
 * change goes through the same reducer actions (and checks) as the Plan view's buttons.
 */
export function ConfirmCard({
  draft,
  app,
  dispatch,
  onChoose,
  onDone,
}: {
  draft: Draft;
  app: AppState;
  dispatch: (a: AppAction) => void;
  /** Proposes the chosen option's plan (the Plan view's Choose); false when it cannot. */
  onChoose: (optionId: string) => boolean;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  if (draft.kind === 'replace')
    return (
      <Card
        question={`Replace your current plan with “${draft.label}”? The steps you accepted would be replaced by newly proposed ones; anything you reported stays on record.`}
        yes="Replace plan"
        busy={busy}
        onYes={() => {
          setBusy(true);
          onChoose(draft.optionId);
          onDone();
        }}
        onNo={onDone}
      />
    );
  const step = app.actions.find((a) => a.id === draft.stepId);
  const close = (text: string) => (
    <div className={styles.card} data-testid={TEST_IDS.confirmCard} role="status">
      <p>{text}</p>
      <div className={styles.row}>
        <button
          type="button"
          className={styles.button}
          data-testid={TEST_IDS.confirmNo}
          onClick={onDone}
        >
          Close
        </button>
      </div>
    </div>
  );
  if (!step) return close('That step is no longer in your plan.');
  if (draft.kind === 'accept' && step.decision !== 'proposed')
    return close(
      `“${step.title}” is ${step.decision === 'accepted' ? 'already in your plan' : 'not in your plan'}.`,
    );
  if (draft.kind === 'report' && (step.kind !== 'contribution' || step.decision === 'dismissed'))
    return close(`“${step.title}” does not take a contribution.`);

  const question =
    draft.kind === 'accept'
      ? `Add “${step.title}” to your plan?`
      : `Report ${money(draft.amountCents)} to ${bucketName(step.targetBucket ?? '', app.goals)} for “${step.title}”? It will be labeled ${NOT_VERIFIED}.`;
  const yes =
    draft.kind === 'accept'
      ? 'Accept'
      : step.decision === 'proposed'
        ? 'Accept and report'
        : 'Report';

  function confirm() {
    if (busy) return;
    setBusy(true);
    if (step!.decision === 'proposed')
      dispatch({ type: 'decide', id: step!.id, decision: 'accepted' });
    if (draft.kind === 'report')
      dispatch({
        type: 'reportContribution',
        id: step!.id,
        amountCents: draft.amountCents,
        operationId: draft.operationId,
      });
    onDone();
  }

  return <Card question={question} yes={yes} busy={busy} onYes={confirm} onNo={onDone} />;
}

function Card({
  question,
  yes,
  busy,
  onYes,
  onNo,
}: {
  question: string;
  yes: string;
  busy: boolean;
  onYes: () => void;
  onNo: () => void;
}) {
  return (
    <div
      className={styles.card}
      data-testid={TEST_IDS.confirmCard}
      role="group"
      aria-label="Confirm"
    >
      <p>{question}</p>
      <div className={styles.row}>
        <button
          type="button"
          className={styles.primary}
          data-testid={TEST_IDS.confirmYes}
          disabled={busy}
          onClick={onYes}
        >
          {yes}
        </button>
        <button
          type="button"
          className={styles.button}
          data-testid={TEST_IDS.confirmNo}
          onClick={onNo}
        >
          Not now
        </button>
      </div>
    </div>
  );
}
