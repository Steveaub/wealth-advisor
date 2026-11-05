'use client';
import Link from 'next/link';
import { useState } from 'react';
import { TEST_IDS } from '@/lib/testids';
import styles from './advisor.module.css';

export type Entry = 'goal' | 'numbers' | 'demo';

/** Suggested openings; each only fills the box, so the person can edit before starting. */
const PROMPTS: { label: string; text: string }[] = [
  { label: 'Buy a home', text: 'We want to buy a home in about three years' },
  { label: 'Build emergency savings', text: 'We want to build up our emergency savings' },
  { label: 'Plan for retirement', text: 'We want to plan for retirement' },
];

/**
 * S1, conversation first: one question and a message box. Quick numbers and the demo household
 * stay one click away; the fictional-data box is still required before anything starts.
 */
export function Landing({
  consent,
  provider,
  onConsent,
  onStart,
}: {
  consent: boolean;
  provider: boolean;
  onConsent: (fictionalOnly: boolean, provider: boolean) => void;
  /** `message` is the person's first message, sent as soon as the chat opens. */
  onStart: (entry: Entry, message?: string) => void;
}) {
  const [message, setMessage] = useState('');
  return (
    <section className={styles.landing} aria-labelledby="landing-title">
      <h1 id="landing-title">What would you like your money to help you accomplish?</h1>
      <p className={styles.muted}>Tell the advisor in your own words; it works from there.</p>
      <form
        className={styles.landingForm}
        onSubmit={(e) => {
          e.preventDefault();
          if (consent) onStart('goal', message.trim() || undefined);
        }}
      >
        <label htmlFor="landing-message" className={styles.visuallyHidden}>
          Your fictional goal
        </label>
        <textarea
          id="landing-message"
          rows={2}
          maxLength={1400}
          value={message}
          placeholder="For example: we want to buy a home in about three years"
          data-testid={TEST_IDS.landingInput}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <button className={styles.primary} disabled={!consent} data-testid={TEST_IDS.startWithGoal}>
          Start
        </button>
      </form>
      <div className={styles.prompts} role="group" aria-label="Suggested goals">
        {PROMPTS.map((p) => (
          <button
            key={p.label}
            type="button"
            className={styles.button}
            onClick={() => setMessage(p.text)}
          >
            {p.label}
          </button>
        ))}
      </div>
      <label className={styles.check}>
        <input
          type="checkbox"
          checked={consent}
          data-testid={TEST_IDS.fictionalConsent}
          onChange={(e) => onConsent(e.target.checked, e.target.checked && provider)}
        />
        <span>
          I’ll use fictional details only. This demo is not for real financial information.
        </span>
      </label>
      <p className={styles.muted}>
        Or{' '}
        <button
          type="button"
          className={styles.link}
          disabled={!consent}
          data-testid={TEST_IDS.startWithNumbers}
          onClick={() => onStart('numbers')}
        >
          enter quick numbers
        </button>{' '}
        ·{' '}
        <button
          type="button"
          className={styles.link}
          disabled={!consent}
          data-testid={TEST_IDS.loadDemoHousehold}
          onClick={() => onStart('demo')}
        >
          load the demo household
        </button>
      </p>
      <details>
        <summary>Optional: use Gemini for the conversation</summary>
        <p className={styles.muted}>
          Without this opt-in (or with no key on the server), replies come from a labeled demo
          advisor, never presented as AI. Your session is kept only in this browser.
        </p>
        <p className={styles.muted}>
          With this opt-in, your fictional messages, recent conversation and profile notes are sent
          to Google’s Gemini API, whose unpaid-service terms may allow product improvement and human
          review. Clearing here cannot recall what was already sent. Never enter real names, account
          numbers or credentials. <Link href="/privacy">Demo data notice</Link>
        </p>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={provider}
            disabled={!consent}
            onChange={(e) => onConsent(consent, e.target.checked)}
          />
          <span>Allow sending this fictional conversation to Gemini.</span>
        </label>
      </details>
    </section>
  );
}
