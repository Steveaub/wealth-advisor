'use client';
import { useEffect, useRef, useState } from 'react';
import { MODE_LABELS, type AdvisorMode } from '@/lib/advisor/contracts';
import { responseSchema } from '@/lib/intake/contracts';
import type { AppState } from '@/lib/state/contracts';
import { letterId, type AppAction } from '@/lib/state/reducer';
import { TEST_IDS } from '@/lib/testids';
import styles from './advisor.module.css';
import { proposalsFrom, toIntakeState } from './intake-bridge';
import { ModeBadge } from './mode-badge';
import { ReviewCard } from './review-card';

/** The discovery route reused for Tier 1 (spec §5); its guards are unchanged. */
export const DISCOVERY_ENDPOINT = '/api/intake';

const FALLBACK_WORDS: Record<string, string> = {
  no_provider_consent: 'Gemini is not opted in',
  not_configured: 'Gemini is not configured on this server',
  busy: 'Gemini was busy',
  call_cap: 'the Gemini demo limit was reached',
  rate_limited: 'Gemini rate-limited the request',
  timeout: 'Gemini timed out',
  network: 'Gemini could not be reached',
};

/**
 * S1–S3 chat: advisor bubbles each carry a mode badge; a change of mode inserts a one-line notice
 * with the reason. Proposed facts and goals go to the batch review card, never straight into use.
 */
export function ChatPane({
  app,
  opener,
  dispatch,
}: {
  app: AppState;
  /** First advisor line, written from engine figures (scripted, so labeled scripted). */
  opener: string;
  dispatch: (a: AppAction) => void;
}) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [modeNotice, setModeNotice] = useState('');
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const consent = app.consent.fictionalOnly;

  async function send() {
    const text = message.trim();
    if (!consent || busy || !text) return;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setError('');
    setMessage('');
    const turnId = letterId('turn');
    const history = app.turns.map((t) => ({
      role: t.role === 'advisor' ? ('model' as const) : ('user' as const),
      text: t.text,
    }));
    dispatch({ type: 'addTurn', role: 'user', text });
    try {
      const response = await fetch(DISCOVERY_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abort.signal,
        body: JSON.stringify({
          message: text,
          turnId,
          history,
          state: toIntakeState(app.ledger, app.goals),
          consent: true,
          providerConsent: app.consent.provider,
        }),
      });
      if (!response.ok)
        throw new Error(
          response.status === 429
            ? 'Please wait a minute, then try again. Your confirmed numbers are safe.'
            : 'The advisor could not process this message. Nothing new was noted; try again.',
        );
      const result = responseSchema.parse(await response.json());
      const mode: AdvisorMode = result.mode;
      const previous = [...app.turns].reverse().find((t) => t.mode)?.mode;
      if (previous && previous !== mode)
        setModeNotice(
          `${result.fallbackReason ? `${FALLBACK_WORDS[result.fallbackReason] ?? 'Gemini was unavailable'} — ` : ''}switched to ${MODE_LABELS[mode]}.`,
        );
      else if (!previous && result.fallbackReason && app.consent.provider)
        setModeNotice(
          `${FALLBACK_WORDS[result.fallbackReason] ?? 'Gemini was unavailable'} — using ${MODE_LABELS[mode]}.`,
        );
      const proposals = proposalsFrom(result, text, new Date(), app.goals, letterId);
      if (proposals.facts.length) dispatch({ type: 'proposeFacts', facts: proposals.facts });
      if (proposals.goals.length) dispatch({ type: 'proposeGoals', goals: proposals.goals });
      dispatch({ type: 'addTurn', role: 'advisor', text: result.reply, mode });
      if (proposals.rejected)
        setError('Some notes could not be matched to your words, so they were left out.');
    } catch (e) {
      if (abort.signal.aborted) return;
      setError(e instanceof Error ? e.message : 'The advisor is unavailable. Nothing changed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.composer}>
      <div className={styles.log} role="log" aria-live="polite" aria-label="Conversation">
        <div className={styles.bubble} data-testid={TEST_IDS.advisorBubble}>
          <ModeBadge mode="scripted" />
          <p>{opener}</p>
        </div>
        {app.turns.map((t, i) =>
          t.role === 'user' ? (
            <div key={i} className={styles.userBubble}>
              {t.text}
            </div>
          ) : (
            <div key={i} className={styles.bubble} data-testid={TEST_IDS.advisorBubble}>
              <ModeBadge mode={t.mode ?? 'local'} />
              <p>{t.text}</p>
            </div>
          ),
        )}
        {modeNotice && (
          <p className={styles.notice} role="status" data-testid={TEST_IDS.modeNotice}>
            {modeNotice}
          </p>
        )}
      </div>
      <ReviewCard
        ledger={app.ledger}
        goals={app.goals}
        onConfirm={(factIds, goalIds) => {
          if (factIds.length) dispatch({ type: 'confirmFacts', ids: factIds });
          if (goalIds.length) dispatch({ type: 'confirmGoals', ids: goalIds });
        }}
        onDiscard={(factIds, goalIds) => {
          if (factIds.length) dispatch({ type: 'discardFacts', ids: factIds });
          if (goalIds.length) dispatch({ type: 'discardGoals', ids: goalIds });
        }}
      />
      <form
        className={styles.composer}
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <label htmlFor="chat-message">Your fictional message</label>
        <textarea
          id="chat-message"
          maxLength={1400}
          value={message}
          data-testid={TEST_IDS.chatInput}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <div className={styles.row}>
          <button
            className={styles.primary}
            data-testid={TEST_IDS.chatSend}
            disabled={!consent || busy || !message.trim()}
          >
            {busy ? 'Thinking…' : 'Send'}
          </button>
          {busy && (
            <button
              type="button"
              className={styles.button}
              onClick={() => controller.current?.abort()}
            >
              Cancel
            </button>
          )}
        </div>
        {!consent && (
          <p className={styles.reason}>
            Sending is off until you agree to use fictional details only.
          </p>
        )}
        {error && <p role="alert">{error}</p>}
      </form>
    </div>
  );
}
