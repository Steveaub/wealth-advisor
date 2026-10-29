'use client';
import { useId, useState } from 'react';
import type { Trace } from '@/lib/finance/trace';
import { provenanceOf, type FinancialFact } from '@/lib/profile/facts';
import { TEST_IDS } from '@/lib/testids';
import styles from './advisor.module.css';
import { factValue, fieldLabel } from './labels';

const SOURCE: Record<FinancialFact['source']['kind'], string> = {
  manual: 'entered by you',
  conversation: 'from the chat, confirmed by you',
  fictional: 'fictional demo data',
  provider_import: 'provider import',
};

const PROVENANCE: Record<ReturnType<typeof provenanceOf>, string> = {
  stated: 'as you stated it',
  user_reported_change: 'reported · not verified',
  // Unreachable in the demo; never labeled as verified.
  provider_verified: 'from a provider',
};

/**
 * "How this was calculated" (spec §4.8): inputs with value, source and provenance; anything
 * missing; assumptions in plain words (the engine writes them as sentences); the method;
 * versions. Built from the Trace only.
 */
export function HowCalculated({
  trace,
  ledger,
}: {
  trace: Trace | undefined;
  ledger: readonly FinancialFact[];
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!trace) return null;
  const facts = trace.factIds.flatMap((fid) => ledger.filter((f) => f.id === fid));
  return (
    <div>
      <button
        type="button"
        className={styles.link}
        aria-expanded={open}
        aria-controls={id}
        data-testid={TEST_IDS.howCalculated}
        onClick={() => setOpen(!open)}
      >
        How this was calculated
      </button>
      {open && (
        <div id={id} className={styles.panel} data-testid={TEST_IDS.howCalculatedPanel}>
          <dl>
            <dt>Method</dt>
            <dd>{trace.method}</dd>
            <dt>Inputs</dt>
            <dd>
              {facts.length ? (
                <ul className={styles.list}>
                  {facts.map((f) => (
                    <li key={f.id}>
                      {fieldLabel(f.field)}: {factValue(f)} · {SOURCE[f.source.kind]} ·{' '}
                      {PROVENANCE[provenanceOf(f)]}
                    </li>
                  ))}
                </ul>
              ) : (
                'No confirmed inputs yet'
              )}
            </dd>
            <dt>Missing</dt>
            <dd>{trace.missing.length ? trace.missing.map(fieldLabel).join(', ') : 'Nothing'}</dd>
            <dt>Assumptions</dt>
            <dd>
              {trace.assumptionsUsed.length ? (
                <ul className={styles.list}>
                  {trace.assumptionsUsed.map((a) => (
                    <li key={a}>{a}</li>
                  ))}
                </ul>
              ) : (
                'None'
              )}
            </dd>
            <dt>Basis</dt>
            <dd>
              {trace.basis === 'confirmed'
                ? 'Confirmed inputs'
                : trace.basis === 'simulated'
                  ? 'Simulated — not a fact'
                  : 'Preliminary'}
            </dd>
            <dt>Versions</dt>
            <dd>
              Formula {trace.formulaVersion} · assumptions {trace.assumptionsVersion}
              {trace.rulesVersion ? ` · rules ${trace.rulesVersion}` : ''}
            </dd>
          </dl>
        </div>
      )}
    </div>
  );
}
