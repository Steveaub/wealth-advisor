'use client';
import Link from 'next/link';
import { useState } from 'react';
import { TEST_IDS } from '@/lib/testids';
import styles from './advisor.module.css';

export type Entry = 'goal' | 'numbers' | 'demo';

/** Simple line icons, drawn inline so nothing is loaded from elsewhere. */
const ICONS = {
  home: 'M4 11.5 12 5l8 6.5M6.5 10v9h11v-9M10 19v-5h4v5',
  shield: 'M12 4 5.5 6.5v5c0 4.2 2.8 7.4 6.5 8.5 3.7-1.1 6.5-4.3 6.5-8.5v-5L12 4Zm-3 8 2 2 4-4',
  sun: 'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7ZM12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4',
} as const;

/** Suggested openings; each only fills the box, so the person can edit before starting. */
const PROMPTS: { label: string; hint: string; icon: keyof typeof ICONS; text: string }[] = [
  {
    label: 'Buy a home',
    hint: 'When home cash could be ready',
    icon: 'home',
    text: 'We want to buy a home in about three years',
  },
  {
    label: 'Build emergency savings',
    hint: 'A cushion for hard months',
    icon: 'shield',
    text: 'We want to build up our emergency savings.',
  },
  {
    label: 'Plan for retirement',
    hint: 'What your investments could cover',
    icon: 'sun',
    text: 'We want to plan for retirement in about 20 years.',
  },
];

/**
 * S1, conversation first: one question and a message box. Quick numbers and the demo household
 * stay one click away; the fictional-data box is still required before anything starts.
 */
export function Landing({
  consent,
  provider,
  openai,
  onConsent,
  onStart,
}: {
  consent: boolean;
  /** The Gemini opt-in. */
  provider: boolean;
  /** The separate OpenAI opt-in. */
  openai: boolean;
  onConsent: (fictionalOnly: boolean, provider: boolean, openai: boolean) => void;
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
            className={styles.prompt}
            aria-label={p.label}
            onClick={() => setMessage(p.text)}
          >
            <svg
              viewBox="0 0 24 24"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d={ICONS[p.icon]} />
            </svg>
            <strong>{p.label}</strong>
            <span>{p.hint}</span>
          </button>
        ))}
      </div>
      <label className={styles.check}>
        <input
          type="checkbox"
          checked={consent}
          data-testid={TEST_IDS.fictionalConsent}
          onChange={(e) =>
            onConsent(e.target.checked, e.target.checked && provider, e.target.checked && openai)
          }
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
        <summary>Optional: use AI for the conversation</summary>
        <p className={styles.muted}>
          Without this opt-in (or with no key on the server), replies come from a labeled demo
          advisor, never presented as AI. Your session is kept only in this browser.
        </p>
        <p className={styles.muted}>
          Each provider needs its own opt-in. With one, your fictional messages, recent
          conversation, profile notes and the app’s calculated figures and plan steps are sent to
          that provider: OpenAI’s API, or Google’s Gemini API, whose unpaid-service terms may allow
          product improvement and human review. Each reply names the provider that wrote it, and you
          can turn an opt-in off later in the chat. Clearing here cannot recall what was already
          sent. Never enter real names, account numbers or credentials.{' '}
          <Link href="/privacy">Demo data notice</Link>
        </p>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={openai}
            disabled={!consent}
            data-testid={TEST_IDS.openaiConsent}
            onChange={(e) => onConsent(consent, provider, e.target.checked)}
          />
          <span>Allow sending this fictional conversation to OpenAI.</span>
        </label>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={provider}
            disabled={!consent}
            onChange={(e) => onConsent(consent, e.target.checked, openai)}
          />
          <span>Allow sending this fictional conversation to Gemini.</span>
        </label>
      </details>
    </section>
  );
}
