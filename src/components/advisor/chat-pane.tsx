'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { toIntakeState } from '@/lib/advisor/context';
import { MODE_SWITCH_NOTICES, advisorTurnSchema, type AdvisorTurn } from '@/lib/advisor/contracts';
import { JOURNEY_SCRIPTS, journeyFor } from '@/lib/advisor/script';
import { advisorRequestBody } from '@/lib/advisor/state-wire';
import type { AppState } from '@/lib/state/contracts';
import { letterId, type AppAction } from '@/lib/state/reducer';
import { redactSensitive } from '@/lib/profile/facts';
import { TEST_IDS } from '@/lib/testids';
import styles from './advisor.module.css';
import { replyActions } from './advisor-bridge';
import { ModeBadge } from './mode-badge';
import { ReviewCard } from './review-card';

/** The advisor route (B7): the intake guards run unchanged, then the answer is labeled truthfully. */
export const ADVISOR_ENDPOINT = '/api/advisor';

/**
 * S1–S3 chat: advisor bubbles each carry a mode badge; a fallback or a change of mode inserts a
 * one-line notice with the reason. Proposed facts and goals go to the batch review card, never
 * straight into use. Intents only move the view; every figure still comes from the engine.
 */
export function ChatPane({
  app,
  opener,
  firstMessage,
  customAmount = null,
  confirm = null,
  dispatch,
  onIntents,
}: {
  app: AppState;
  /** First advisor line, written from engine figures (scripted, so labeled scripted). */
  opener: string;
  /** The person's message from the landing box, sent once when the chat opens. */
  firstMessage?: string;
  /** A monthly amount typed into the options, sent so the server shows the same options. */
  customAmount?: number | null;
  /** A confirmation card for a step the advisor asked about; shown under the review card. */
  confirm?: ReactNode;
  dispatch: (a: AppAction) => void;
  /**
   * Applies the reply's intents to the current views. `sent` is what the message was sent
   * from; returns an explanation when a choice was left out because the numbers changed.
   */
  onIntents: (
    intents: AdvisorTurn['intents'],
    sent: { app: AppState; customAmount: number | null },
  ) => string | null;
}) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [modeNotice, setModeNotice] = useState('');
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  // The records as they are now: a reply is merged into these, never into the copy captured
  // when its message was sent, so a goal edited meanwhile keeps its newer values (Codex PR #57).
  const latest = useRef(app);
  useEffect(() => {
    latest.current = app;
  }, [app]);
  const firstSent = useRef(false);
  useEffect(() => {
    if (!firstMessage || firstSent.current) return;
    // Deferred so a development double-mount cancels the first timer instead of the request.
    const timer = setTimeout(() => {
      firstSent.current = true;
      void send(firstMessage);
    }, 0);
    return () => clearTimeout(timer);
    // Runs once per first message; `send` reads the latest state when it fires.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstMessage]);
  const consent = app.consent.fictionalOnly;
  const lastMode = [...app.turns].reverse().find((t) => t.mode)?.mode;
  // In scripted mode (or before any reply), offer the next walkthrough message as a suggestion.
  const said = new Set(app.turns.filter((t) => t.role === 'user').map((t) => t.text));
  const suggestion =
    lastMode === undefined || lastMode === 'scripted'
      ? JOURNEY_SCRIPTS[
          journeyFor(
            [...said],
            app.goals.filter((g) => g.status !== 'discarded').map((g) => g.kind),
          )
        ].find((s) => !said.has(s.message))?.message
      : undefined;

  async function send(typed = message) {
    // A credential or identifier typed by mistake is removed here, before it is shown, stored or
    // sent, so the conversation can continue with the rest of the message.
    const raw = typed.trim();
    const text = redactSensitive(raw);
    if (!consent || busy || !text) return;
    if (text !== raw)
      setModeNotice(
        'Something that looked like a credential or account number was removed before sending.',
      );
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setError('');
    setMessage('');
    const turnId = letterId('turn');
    const sent = { app, customAmount };
    const history = app.turns.map((t) => ({
      role: t.role === 'advisor' ? ('model' as const) : ('user' as const),
      text: redactSensitive(t.text),
    }));
    dispatch({ type: 'addTurn', role: 'user', text });
    try {
      const response = await fetch(ADVISOR_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abort.signal,
        // With the advisor's records so the server can rebuild the engine view for the reply.
        body: advisorRequestBody(
          {
            message: text,
            turnId,
            history,
            state: toIntakeState(app.ledger, app.goals),
            consent: true,
            providerConsent: app.consent.provider,
            openaiConsent: app.consent.openai === true,
          },
          app,
          customAmount,
        ),
      });
      if (!response.ok)
        throw new Error(
          response.status === 429
            ? 'Please wait a minute, then try again. Your confirmed numbers are safe.'
            : 'The advisor could not process this message. Nothing new was noted; try again.',
        );
      const turn = advisorTurnSchema.parse(await response.json());
      if (turn.fallbackReason) setModeNotice(turn.notice);
      else if (lastMode && lastMode !== turn.mode) setModeNotice(MODE_SWITCH_NOTICES[turn.mode]);
      else setModeNotice('');
      const now = latest.current;
      const result = replyActions(turn, text, new Date(), app, now, letterId);
      for (const action of result.actions) dispatch(action);
      const staleChoice = turn.intents.length ? onIntents(turn.intents, sent) : null;
      // When part of the reply was left out as stale, the bubble says what was actually applied
      // (one explanation, no "I noted…" for a correction that was not applied, and no "Here is
      // a plan" for a choice that was not made).
      dispatch({
        type: 'addTurn',
        role: 'advisor',
        text: staleChoice ?? result.reply ?? turn.reply,
        mode: turn.mode,
      });
      const changed = now.goals !== app.goals || now.ledger !== app.ledger;
      setError(
        [
          result.stale || staleChoice
            ? ''
            : changed
              ? 'Your details changed while the advisor was replying, so figures in this reply may be out of date. Ask again for current figures.'
              : '',
          result.rejected
            ? 'Some notes could not be matched to your words, so they were left out.'
            : '',
        ]
          .filter(Boolean)
          .join(' '),
      );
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
        revisions={app.goalRevisions}
        onConfirm={(factIds, goalIds) => {
          if (factIds.length) dispatch({ type: 'confirmFacts', ids: factIds });
          if (goalIds.length) dispatch({ type: 'confirmGoals', ids: goalIds });
        }}
        onDiscard={(factIds, goalIds) => {
          if (factIds.length) dispatch({ type: 'discardFacts', ids: factIds });
          if (goalIds.length) dispatch({ type: 'discardGoals', ids: goalIds });
        }}
      />
      {confirm}
      <form
        className={styles.composer}
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <label htmlFor="chat-message" className={styles.visuallyHidden}>
          Your fictional message
        </label>
        <textarea
          id="chat-message"
          maxLength={1400}
          placeholder="Share details or ask a question…"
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
          {suggestion && !busy && (
            <button type="button" className={styles.link} onClick={() => setMessage(suggestion)}>
              Try: “{suggestion}”
            </button>
          )}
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
        {/* The separate OpenAI opt-in, here too so a returning session can give or withdraw it. */}
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={app.consent.openai === true}
            disabled={!consent}
            data-testid={TEST_IDS.chatOpenaiConsent}
            onChange={(e) =>
              dispatch({
                type: 'consent',
                fictionalOnly: consent,
                provider: app.consent.provider,
                openai: e.target.checked,
              })
            }
          />
          <span>
            Use OpenAI for replies: sends this fictional conversation, your notes and the app’s
            figures to OpenAI’s API. Turning this off stops future sending; it cannot recall what
            was already sent.
          </span>
        </label>
      </form>
    </div>
  );
}
