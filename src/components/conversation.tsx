'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  acceptClaim,
  discardClaim,
  type Claim,
  type ConversationResponse,
} from '@/lib/conversation';

export function Conversation() {
  const [message, setMessage] = useState(
    'I earn commission. I spend more on dining after a promotion. I want to retire.',
  );
  const [consent, setConsent] = useState(false);
  const [aiConsent, setAiConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [response, setResponse] = useState<ConversationResponse | null>(null);
  const [accepted, setAccepted] = useState<Claim[]>([]);
  const [correction, setCorrection] = useState<string | undefined>();
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
      active.current?.abort();
    },
    [],
  );
  function cancelPending() {
    generation.current++;
    active.current?.abort();
    setBusy(false);
    setError('');
  }
  function clearConversation() {
    cancelPending();
    setResponse(null);
    setAccepted([]);
    setMessage('');
    setCorrection(undefined);
    setConsent(false);
    setAiConsent(false);
  }
  async function send(event: React.FormEvent) {
    event.preventDefault();
    const requestGeneration = ++generation.current;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/conversation', {
        method: 'POST',
        signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message,
          consent,
          aiConsent,
          ...(correction ? { correctionOf: correction } : {}),
        }),
      });
      if (requestGeneration !== generation.current) return;
      if (!res.ok) {
        setError(
          res.status === 429
            ? 'Please pause before sending another message.'
            : 'Could not process this message. Check consent and use a short fictional statement.',
        );
        return;
      }
      const result = await res.json();
      if (requestGeneration !== generation.current) return;
      setResponse(result);
      setCorrection(undefined);
    } catch {
      if (requestGeneration !== generation.current) return;
      setError('The conversation service is unavailable. Your financial form still works.');
    } finally {
      if (requestGeneration === generation.current) setBusy(false);
    }
  }
  return (
    <section className="card conversation" aria-labelledby="conversation-title">
      <div className="section-title">
        <div>
          <span className="tag">CONVERSATIONAL DISCOVERY</span>
          <h2 id="conversation-title">A little context goes a long way.</h2>
        </div>
        <span className="card-icon lavender" aria-hidden="true">
          ✧
        </span>
      </div>
      <p className="muted">
        Read <Link href="/privacy">how demo data is handled</Link>. Explore with fictional details.
        Chat proposes notes for review; it never changes your financial inputs or calculates
        results.
      </p>
      <form onSubmit={send}>
        <label htmlFor="conversation-message">
          What would you like your money to make possible?
        </label>
        <textarea
          id="conversation-message"
          maxLength={1200}
          rows={3}
          required
          value={message}
          onChange={(e) => setMessage(e.target.value)}
        />
        <label className="check">
          <input
            type="checkbox"
            checked={consent}
            onChange={(e) => {
              if (!e.target.checked) cancelPending();
              setConsent(e.target.checked);
            }}
          />{' '}
          I’m using fictional details and consent to process this message.
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={aiConsent}
            onChange={(e) => {
              if (!e.target.checked) cancelPending();
              setAiConsent(e.target.checked);
            }}
          />{' '}
          Allow an optional AI follow-up using topic labels only. If unavailable, use the labeled
          demo fallback.
        </label>
        {correction && (
          <p className="notice">
            Write a replacement for your selected note. The original stays until you accept the
            correction.
          </p>
        )}
        <button className="button primary" disabled={!consent || busy} type="submit">
          {busy ? 'Considering…' : 'Explore this thought'}
        </button>
        <button className="text-button" type="button" onClick={clearConversation}>
          Clear conversation and notes
        </button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {response && (
        <div className="chat-response" aria-live="polite">
          <span className="tag">
            {response.mode === 'ai'
              ? 'AI-SELECTED FOLLOW-UP'
              : 'DETERMINISTIC DEMO · NOT AN AI MODEL'}
          </span>
          <p>{response.reply}</p>
          <p className="muted small">{response.notice}</p>
          {response.claims.map((claim) => (
            <div className="claim" key={claim.id}>
              <strong>Proposed note · unverified self-report</strong>
              <p>{claim.value}</p>
              <blockquote>{claim.sourceQuote}</blockquote>
              <p className="small muted">
                Source: user self-report · Confidence: self-report, not verified
              </p>
              <button
                className="button secondary small"
                onClick={() => {
                  setAccepted(acceptClaim(accepted, claim));
                  setResponse({
                    ...response,
                    claims: response.claims.filter((c) => c.id !== claim.id),
                  });
                }}
              >
                Accept note
              </button>
              <button
                className="text-button"
                onClick={() =>
                  setResponse({
                    ...response,
                    claims: response.claims.filter((c) => c.id !== claim.id),
                  })
                }
              >
                Discard note
              </button>
            </div>
          ))}
        </div>
      )}
      {accepted.length > 0 && (
        <div>
          <h3>Your reviewed notes</h3>
          <p className="muted small">
            Accepted as your self-report, not verified financial facts. These notes remain in page
            memory only.
          </p>
          {accepted.map((claim) => (
            <div className="claim accepted" key={claim.id}>
              <p>{claim.value}</p>
              <blockquote>{claim.sourceQuote}</blockquote>
              <button
                className="text-button"
                onClick={() => {
                  setCorrection(claim.id);
                  setMessage('');
                }}
              >
                Correct note
              </button>
              <button
                className="text-button"
                onClick={() => setAccepted(discardClaim(accepted, claim.id))}
              >
                Delete note
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
