'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { FlowPyramid } from '@/components/picture/flow-pyramid';
import styles from '@/app/prototype/prototype.module.css';
import {
  fields,
  labels,
  emptyState,
  formatFact,
  review,
  responseSchema,
  type IntakeState,
} from '@/lib/intake/contracts';
import { intakeSummary } from '@/lib/intake/finance';
import { money } from '@/components/format';
type Turn = { role: 'user' | 'model'; text: string; mode?: string };
export function FinancialIntake() {
  const [state, setState] = useState<IntakeState>(emptyState);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [message, setMessage] = useState('');
  const [consent, setConsent] = useState(false);
  const [providerConsent, setProviderConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('No model call has been made.');
  const [error, setError] = useState('');
  const [layer, setLayer] = useState('today');
  const controller = useRef<AbortController | null>(null);
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
      controller.current?.abort();
    },
    [],
  );
  const summary = intakeSummary(state);
  const pendingFacts = state.facts.filter((f) => ['proposed', 'estimated'].includes(f.status));
  const pendingGoals = state.goals.filter((g) => ['proposed', 'estimated'].includes(g.status));
  function cancel() {
    generation.current++;
    controller.current?.abort();
    setBusy(false);
  }
  function reset() {
    cancel();
    setState(emptyState());
    setTurns([]);
    setMessage('');
    setError('');
    setConsent(false);
    setProviderConsent(false);
    setNotice(
      'Cleared from this page. Previously sent messages cannot be recalled from Google; provider terms apply.',
    );
  }
  async function send() {
    if (!consent || busy || !message.trim()) return;
    if (state.facts.length > 85 || state.goals.length > 30) {
      setError(
        'This short demo has reached its note limit. Review your profile, then clear to start another fictional conversation.',
      );
      return;
    }
    const text = message.trim(),
      turnId = crypto.randomUUID(),
      version = ++generation.current;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setError('');
    setMessage('');
    setTurns([...turns, { role: 'user', text }]);
    try {
      const response = await fetch('/api/intake', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: abort.signal,
        body: JSON.stringify({
          message: text,
          turnId,
          history: turns.slice(-12).map((t) => ({ role: t.role, text: t.text })),
          state: {
            facts: state.facts
              .filter((f) => ['confirmed', 'proposed', 'estimated'].includes(f.status))
              .map((f) => ({ ...f, evidence: f.evidence.slice(0, 240) })),
            goals: state.goals
              .filter((g) => ['confirmed', 'proposed', 'estimated'].includes(g.status))
              .map((g) => ({ ...g, evidence: g.evidence.slice(0, 240) })),
          },
          consent: true,
          providerConsent,
        }),
      });
      if (!response.ok)
        throw new Error(
          response.status === 429
            ? 'Please wait a minute, then try again. Your confirmed notes are safe on this page.'
            : 'The intake service could not process this message. No new facts were accepted; try again.',
        );
      const result = responseSchema.parse(await response.json());
      if (version !== generation.current) return;
      if (
        [...result.facts, ...result.goals].some(
          (f) => f.turnId !== turnId || !text.includes(f.evidence),
        )
      )
        throw new Error(
          'The proposed notes could not be checked against your message. Nothing new was accepted.',
        );
      setState((prev) => ({
        facts: [
          ...prev.facts.map((f) =>
            result.facts.some((n) => n.field === f.field) &&
            ['proposed', 'estimated'].includes(f.status)
              ? { ...f, status: 'superseded' as const }
              : f,
          ),
          ...result.facts,
        ],
        goals: [...prev.goals, ...result.goals],
      }));
      setTurns((prev) => [...prev, { role: 'model', text: result.reply, mode: result.mode }]);
      setNotice(result.notice);
    } catch (e) {
      if (version === generation.current) {
        setError(
          e instanceof Error
            ? e.message
            : 'The service is unavailable. Your confirmed profile is unchanged.',
        );
        setNotice(
          'No new facts collected. Provider processing may already have occurred if a request was in flight.',
        );
      }
    } finally {
      if (version === generation.current) setBusy(false);
    }
  }
  return (
    <main className={styles.shell}>
      <header className={styles.header}>
        <Link href="/intake" className={styles.brand}>
          wealth advisor<span> / let’s talk it through</span>
        </Link>
        <button onClick={reset}>Clear conversation and profile</button>
      </header>
      <p className={styles.notice}>
        Fictional financial intake · No accounts connected or money movement. Confirmed means
        accepted by you, not independently verified. This is not a complete plan or professional
        advice.
      </p>
      <div className={styles.layout}>
        <section id="conversation" className={styles.conversation} aria-labelledby="intake-title">
          <a className={styles.mobileJump} href="#picture">
            See your financial picture ↓
          </a>
          <h1 id="intake-title">
            Let’s start with
            <br />
            what matters to you.
          </h1>
          <p>
            You can change topics, ask a question, or correct an earlier answer. I’ll keep proposed
            notes separate until you review them.
          </p>
          <details className={styles.assumptions}>
            <summary>Before using Gemini: data handling</summary>
            <p>
              With your separate opt-in, your fictional messages, recent conversation and active
              profile notes go to Google’s Gemini API. Google’s unpaid-service terms may allow
              product improvement and human review; do not send real financial details, names,
              account numbers or secrets. This is not a private financial vault. Google controls its
              processing/retention; clearing here cannot delete what has already been sent. Hosting
              may retain request metadata. No request-body logging or server profile storage is
              implemented here.
            </p>
            <p>
              <a href="https://ai.google.dev/gemini-api/terms" target="_blank" rel="noreferrer">
                Google Gemini API terms
              </a>{' '}
              · <Link href="/privacy">Demo data notice</Link>
            </p>
          </details>
          <label className={styles.toggle}>
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => {
                cancel();
                setConsent(e.target.checked);
                if (!e.target.checked) setProviderConsent(false);
              }}
            />
            I will use fictional details only and consent to process them in this demo.
          </label>
          <label className={styles.toggle}>
            <input
              type="checkbox"
              checked={providerConsent}
              disabled={!consent}
              onChange={(e) => {
                cancel();
                setProviderConsent(e.target.checked);
                setNotice(
                  e.target.checked
                    ? 'Google processing allowed for future messages, if the server is enabled and free-tier verified.'
                    : 'Google processing paused. Previously sent messages cannot be recalled.',
                );
              }}
            />
            I understand Google’s unpaid-service data handling and allow sending this fictional
            conversation and profile to Gemini.
          </label>
          <div aria-label="Conversation" role="log" aria-live="polite">
            {turns.length === 0 ? (
              <div className={styles.advisor}>
                <strong>Wealth Advisor</strong>
                <p>What brought you here, and what would you like your money to help you do?</p>
              </div>
            ) : (
              turns.map((t, i) => (
                <div key={i} className={styles.advisor}>
                  <strong>
                    {t.role === 'user'
                      ? 'You'
                      : t.mode === 'gemini'
                        ? 'Gemini · AI intake'
                        : 'Local fallback · limited script'}
                  </strong>
                  <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{t.text}</p>
                </div>
              ))
            )}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <label htmlFor="intake-message">
              Your fictional message
              <textarea
                id="intake-message"
                maxLength={1400}
                rows={4}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                style={{
                  display: 'block',
                  width: '100%',
                  padding: 12,
                  margin: '12px 0',
                  font: 'inherit',
                  background: '#fffdf7',
                  border: '1px solid #8a8175',
                  borderRadius: 4,
                }}
              />
            </label>
            <button className={styles.primary} disabled={!consent || busy || !message.trim()}>
              {busy ? 'Listening…' : 'Send message'}
            </button>
            {busy && (
              <button type="button" onClick={cancel}>
                Cancel response
              </button>
            )}
          </form>
          <p className={styles.caption} role="status">
            {notice}
          </p>
          {error && <p role="alert">{error}</p>}
          {(pendingFacts.length > 0 || pendingGoals.length > 0) && (
            <section aria-labelledby="review-title">
              <h2 id="review-title">Does this sound right?</h2>
              <p>
                Review each note. Correct it in conversation or discard it; calculations only use
                confirmed facts.
              </p>
              {pendingFacts.map((f) => (
                <div className={styles.confirm} key={f.id}>
                  <p>
                    <strong>
                      {labels[f.field]}: {formatFact(f)}
                    </strong>{' '}
                    · {f.status}
                  </p>
                  <blockquote style={{ margin: '12px 0', overflowWrap: 'anywhere' }}>
                    {f.evidence}
                  </blockquote>
                  {state.facts.some(
                    (old) => old.field === f.field && old.status === 'confirmed',
                  ) && (
                    <p>
                      Correction proposed. Your previous confirmed amount stays in use until you
                      confirm this replacement.
                    </p>
                  )}
                  <button disabled={busy} onClick={() => setState((s) => review(s, f.id, true))}>
                    Confirm {labels[f.field]}
                  </button>
                  <button disabled={busy} onClick={() => setState((s) => review(s, f.id, false))}>
                    Discard {labels[f.field]}
                  </button>
                </div>
              ))}
              {pendingGoals.map((g) => (
                <div className={styles.confirm} key={g.id}>
                  <p>
                    <strong>{g.name}</strong> · {g.status}
                    {g.kind === 'retirement'
                      ? ' · monthly lifestyle spending comes next'
                      : g.targetCents === null
                        ? ' · amount still missing'
                        : ` · target ${money(g.targetCents)}`}
                  </p>
                  <blockquote style={{ margin: '12px 0' }}>{g.evidence}</blockquote>
                  <button disabled={busy} onClick={() => setState((s) => review(s, g.id, true))}>
                    Confirm goal {g.name}
                  </button>
                  <button disabled={busy} onClick={() => setState((s) => review(s, g.id, false))}>
                    Discard goal {g.name}
                  </button>
                </div>
              ))}
            </section>
          )}
          <details className={styles.answers}>
            <summary>Your structured profile</summary>
            {fields.map((field) => {
              const f = state.facts.find((f) => f.field === field && f.status === 'confirmed');
              const pending = state.facts.some(
                (f) => f.field === field && ['proposed', 'estimated'].includes(f.status),
              );
              return (
                <div key={field}>
                  <span>
                    {labels[field]}
                    <br />
                    <strong>{f ? formatFact(f) : 'Missing'}</strong> ·{' '}
                    {f
                      ? f.estimated
                        ? 'Confirmed estimate · user report'
                        : 'Confirmed · user report'
                      : pending
                        ? 'Proposed, not used'
                        : 'Missing'}
                  </span>
                </div>
              );
            })}
            {state.goals
              .filter((g) => g.status === 'confirmed')
              .map((g) => (
                <p key={g.id}>
                  Confirmed goal: {g.name} ·{' '}
                  {g.kind === 'retirement'
                    ? 'Monthly lifestyle target; no lump-sum assumption'
                    : g.targetCents === null
                      ? 'Target amount missing'
                      : money(g.targetCents)}
                </p>
              ))}
            <details>
              <summary>Previous and discarded notes</summary>
              {state.facts
                .filter((f) => ['discarded', 'superseded'].includes(f.status))
                .map((f) => (
                  <p key={f.id}>
                    {labels[f.field]}: {formatFact(f)} · {f.status}
                  </p>
                ))}
            </details>
          </details>
        </section>
        <aside id="picture" className={styles.picture} aria-label="Interactive financial pyramid">
          <a className={styles.mobileJump} href="#conversation">
            Back to the conversation ↑
          </a>
          <p className={styles.eyebrow}>YOUR MONEY, TAKING SHAPE</p>
          <h2>Today → safety → choice.</h2>
          <p className={styles.caption}>
            Confirmed fictional inputs only. Missing values stay missing; no example balances are
            inserted. Allocations wait for a later planning conversation.
          </p>
          <FlowPyramid
            income={summary.income === null ? 'Not confirmed' : money(summary.income)}
            spending={summary.spending === null ? 'Not confirmed' : money(summary.spending)}
            toSafety="Not proposed"
            toLongTerm="Not proposed"
            layers={[
              { id: 'today', title: 'Today', detail: 'Bills & lifestyle', ariaLabel: '01 Today' },
              {
                id: 'safety',
                title: 'Safety',
                ariaLabel: '02 Safety',
                detail:
                  summary.runway === null
                    ? 'Confirm cash and budget'
                    : `${summary.runway.toFixed(1)} months of backup`,
              },
              {
                id: 'optional',
                title: 'Work Optional',
                ariaLabel: '03 Work Optional',
                detail:
                  summary.funded === null
                    ? 'Confirm lifestyle and investments'
                    : `${summary.funded.toFixed(1)} lifestyle months / year`,
              },
            ]}
            layer={layer}
            onLayer={setLayer}
          />
          <section id="layer-detail" className={styles.detail} aria-live="polite">
            <h3>
              {layer === 'today'
                ? 'What life costs today'
                : layer === 'safety'
                  ? 'Cash for a difficult stretch'
                  : 'More choice about working'}
            </h3>
            <p>
              {layer === 'today'
                ? 'Income and listed spending appear as you confirm them. We do not assume missing costs are zero.'
                : layer === 'safety'
                  ? 'Cash runway needs confirmed emergency cash, necessities, other must-pay bills and meals-out spending. A reduced budget keeps half of meals out and fun; necessary travel belongs in necessities.'
                  : 'Retirement starts with monthly lifestyle spending. Investment funding uses a separate illustrative withdrawal assumption, not an investment return or guarantee.'}
            </p>
          </section>
          <section aria-labelledby="observations-title">
            <h2 id="observations-title">A first look, not the full plan.</h2>
            {summary.observations.length ? (
              summary.observations.map((text, i) => <p key={i}>{text}</p>)
            ) : (
              <p>
                We’ll share a small calculation when its relevant inputs are confirmed. A
                comprehensive plan still needs the wider household, debt, goals and risk discussion.
              </p>
            )}
          </section>
        </aside>
      </div>
      <footer className={styles.footer}>
        <Link href="/">Advisor home</Link> · <Link href="/privacy">Demo data & limitations</Link>
      </footer>
    </main>
  );
}
