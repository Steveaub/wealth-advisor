'use client';
import Link from 'next/link';
import { TEST_IDS } from '@/lib/testids';
import styles from './advisor.module.css';

export type Entry = 'goal' | 'numbers' | 'demo';

/** S1: two ways in plus the demo household, behind one required fictional-data checkbox. */
export function Landing({
  consent,
  provider,
  onConsent,
  onStart,
}: {
  consent: boolean;
  provider: boolean;
  onConsent: (fictionalOnly: boolean, provider: boolean) => void;
  onStart: (entry: Entry) => void;
}) {
  const choices: { entry: Entry; title: string; body: string; testId: string }[] = [
    {
      entry: 'goal',
      title: 'Start with a goal',
      body: 'Tell the advisor what you want your money to make possible.',
      testId: TEST_IDS.startWithGoal,
    },
    {
      entry: 'numbers',
      title: 'Start with my numbers',
      body: 'Eight quick fields; leave any of them blank.',
      testId: TEST_IDS.startWithNumbers,
    },
    {
      entry: 'demo',
      title: 'Load demo household',
      body: 'Jordan: a fictional household saving for a home.',
      testId: TEST_IDS.loadDemoHousehold,
    },
  ];
  return (
    <section className={styles.landing} aria-labelledby="landing-title">
      <h1 id="landing-title">What would you like your money to make possible?</h1>
      <p>
        A planning demo that shows your money today, your safety net and your longer-term freedom,
        then compares options and tracks a plan. Every figure comes from a transparent calculation.
      </p>
      <label className={styles.check}>
        <input
          type="checkbox"
          checked={consent}
          data-testid={TEST_IDS.fictionalConsent}
          onChange={(e) => onConsent(e.target.checked, e.target.checked && provider)}
        />
        <span>I’ll use fictional details only.</span>
      </label>
      {!consent && (
        <p className={styles.reason} role="note">
          Tick the fictional-details box to start. This demo is not for real financial information.
        </p>
      )}
      <div className={styles.choices}>
        {choices.map((c) => (
          <button
            key={c.entry}
            type="button"
            className={styles.choice}
            disabled={!consent}
            data-testid={c.testId}
            onClick={() => onStart(c.entry)}
          >
            <strong>{c.title}</strong>
            <span>{c.body}</span>
          </button>
        ))}
      </div>
      <p className={styles.muted}>
        Without the optional Gemini opt-in (or with no key on the server), replies come from a
        labeled demo advisor, never presented as AI. Your session is kept only in this browser.
      </p>
      <details>
        <summary>Optional: use Gemini for the conversation</summary>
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
