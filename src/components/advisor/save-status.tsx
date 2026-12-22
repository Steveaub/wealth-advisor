'use client';
import Link from 'next/link';
import type { CheckState, SaveStatus, SyncView } from '@/lib/state/profile-sync';
import { SYNC_TEXT } from '@/lib/state/profile-sync';
import type { ProfileControls } from '@/lib/state/use-app-store';
import { TEST_IDS } from '@/lib/testids';
import styles from './advisor.module.css';

/**
 * The signed-in save state (S3.3): one line while things are fine, and a message with the
 * person's choices when they are not. Every text is fixed (profile-sync.ts); nothing here sends a
 * write except the buttons the person presses.
 */
export function SaveStatusBar({ profile }: { profile: ProfileControls }) {
  const { view } = profile;
  const body = content(view, profile);
  if (!body) return null;
  return (
    <div
      className={styles.notices}
      role="status"
      aria-live="polite"
      data-testid={TEST_IDS.saveStatus}
      data-state={stateOf(view)}
    >
      <div className={styles.notice}>{body}</div>
    </div>
  );
}

/** A stable machine-readable state for tests: phase, or status kind and check. */
function stateOf(view: SyncView): string {
  if (view.phase !== 'ready') return view.phase;
  const s = view.status;
  return 'check' in s ? `${s.kind}:${s.check}` : s.kind;
}

function Button({
  onClick,
  testId,
  children,
}: {
  onClick: () => void;
  testId: string;
  children: React.ReactNode;
}) {
  return (
    <button type="button" className={styles.button} data-testid={testId} onClick={onClick}>
      {children}
    </button>
  );
}

const signIn = (reauth = false) => (
  <Link href={reauth ? '/login?error=reauthenticate' : '/login'} className={styles.link}>
    Sign in again
  </Link>
);

function checkLine(check: CheckState, waiting: string, profile: ProfileControls) {
  if (check === 'checking') return <span>{SYNC_TEXT.checking}</span>;
  return (
    <>
      <span>{check === 'failed' ? SYNC_TEXT.checkFailed : waiting}</span>
      <Button onClick={profile.check} testId={TEST_IDS.checkSaved}>
        {check === 'failed' ? 'Check again' : 'Check now'}
      </Button>
    </>
  );
}

function content(view: SyncView, profile: ProfileControls): React.ReactNode {
  switch (view.phase) {
    case 'loading':
      return <span>{SYNC_TEXT.loading}</span>;
    case 'load_failed':
      return (
        <>
          <span>{view.message}</span>
          {view.retryable && (
            <Button onClick={profile.reload} testId={TEST_IDS.checkSaved}>
              Try again
            </Button>
          )}
        </>
      );
    case 'signed_out':
      return (
        <>
          <span>Your session has ended. Sign in to see your saved plan.</span>
          {signIn()}
        </>
      );
    case 'local_only':
      return null;
    case 'ready':
      return statusContent(view.status, profile);
  }
}

function statusContent(s: SaveStatus, profile: ProfileControls): React.ReactNode {
  switch (s.kind) {
    case 'saved':
      return <span>{s.note ?? SYNC_TEXT.saved}</span>;
    case 'unsaved':
      return <span>{SYNC_TEXT.unsaved}</span>;
    case 'saving':
      return <span>{SYNC_TEXT.saving}</span>;
    case 'resetting':
      return <span>Starting fresh…</span>;
    case 'failed':
      return (
        <>
          <span>{s.message} Your changes are still on this page.</span>
          <Button onClick={profile.saveAgain} testId={TEST_IDS.saveAgain}>
            Try again
          </Button>
        </>
      );
    case 'unknown':
      if (s.check === 'undetermined')
        return (
          <>
            <span>{SYNC_TEXT.undetermined}</span>
            <Button onClick={profile.saveAgain} testId={TEST_IDS.saveAgain}>
              Save again
            </Button>
          </>
        );
      return checkLine(s.check, SYNC_TEXT.unknown, profile);
    case 'reset_unknown':
      if (s.check === 'undetermined')
        return (
          <>
            <span>{SYNC_TEXT.resetUndetermined}</span>
            <Button onClick={profile.startFreshAgain} testId={TEST_IDS.startFreshAgain}>
              Start fresh again
            </Button>
            <Button onClick={profile.keepSaved} testId={TEST_IDS.keepSaved}>
              Keep this plan
            </Button>
          </>
        );
      return checkLine(s.check, SYNC_TEXT.resetUnknown, profile);
    case 'conflict':
      if (!s.remote)
        return (
          <>
            <span>{s.message ?? SYNC_TEXT.conflictUnloaded}</span>
            <Button onClick={profile.check} testId={TEST_IDS.checkSaved}>
              Check again
            </Button>
          </>
        );
      // A reset that found newer data: nothing to choose between, only the saved plan to show.
      if (s.message)
        return (
          <>
            <span>{s.message}</span>
            <Button onClick={profile.keepSaved} testId={TEST_IDS.keepSaved}>
              Show the saved version
            </Button>
          </>
        );
      // The person sees the saved version before anything can replace it (PR #89 review).
      if (!s.mine)
        return (
          <>
            <span>
              {s.cause === 'reset' ? SYNC_TEXT.resetElsewhere : SYNC_TEXT.changedElsewhere}
            </span>
            <Button onClick={profile.review} testId={TEST_IDS.reviewSaved}>
              {s.cause === 'reset' ? 'Show the reset plan' : 'Show the saved version'}
            </Button>
          </>
        );
      return (
        <>
          <span>{s.cause === 'reset' ? SYNC_TEXT.reviewingReset : SYNC_TEXT.reviewingChanged}</span>
          <Button onClick={profile.keepSaved} testId={TEST_IDS.keepSaved}>
            {s.cause === 'reset' ? 'Keep the reset plan' : 'Keep this saved version'}
          </Button>
          <Button onClick={profile.saveAgain} testId={TEST_IDS.saveAgain}>
            Use my version instead
          </Button>
        </>
      );
    case 'reauthenticate':
      return (
        <>
          <span>{SYNC_TEXT.reauthenticate}</span>
          {signIn(true)}
        </>
      );
    case 'signed_out':
      return (
        <>
          <span>{SYNC_TEXT.signedOut}</span>
          {signIn()}
        </>
      );
  }
}
