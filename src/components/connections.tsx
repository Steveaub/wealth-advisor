'use client';
import { useState } from 'react';
import {
  createDemoImport,
  reconcile,
  revokeConnection,
  type Classification,
} from '@/lib/integrations';
import type { FinancialProfile } from '@/lib/finance';
const money = (cents: number) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(cents / 100);
export function Connections({
  onApply,
}: {
  onApply: (
    values: Pick<FinancialProfile, 'eligibleInvestmentsCents' | 'emergencySavingsCents'>,
  ) => void;
}) {
  const [demo, setDemo] = useState<ReturnType<typeof createDemoImport> | null>(null);
  const [consent, setConsent] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const result = demo ? reconcile(demo.userId, demo.connections, demo.batch) : null;
  function load() {
    setDemo(createDemoImport());
    setReviewed(false);
  }
  return (
    <section aria-labelledby="connections-heading">
      <div className="section-title">
        <div>
          <h2 id="connections-heading">Your accounts. One clearer picture.</h2>
          <p className="muted">
            Read-only integration preview with fictional fixtures. No bank or brokerage is
            connected.
          </p>
        </div>
      </div>
      <div className="two-grid">
        <section className="card">
          <span className="card-icon" aria-hidden="true">
            ⇄
          </span>
          <h3>Plaid · banking</h3>
          <span className="tag">SANDBOX ADAPTER · NOT CONNECTED</span>
          <p className="muted">
            Read-only account and transaction adapter. Actual provider access requires server
            credentials and a reviewed authenticated connection flow.
          </p>
        </section>
        <section className="card">
          <span className="card-icon lavender" aria-hidden="true">
            ▥
          </span>
          <h3>SnapTrade · brokerage</h3>
          <span className="tag">FIXTURE PREVIEW · NOT CONNECTED</span>
          <p className="muted">
            Read-only brokerage contract. Provider-approved test access and authenticated credential
            storage are required before any actual connection.
          </p>
        </section>
      </div>
      <section className="card import-card">
        <h3>Try a fictional import</h3>
        <p className="muted">
          Review account classifications before using balances. Holdings are detail inside portfolio
          value, not additional assets. Brokerage cash is never automatically treated as an
          emergency reserve.
        </p>
        <label className="check">
          <input
            type="checkbox"
            checked={consent}
            onChange={(e) => {
              setConsent(e.target.checked);
              if (!e.target.checked) {
                setDemo(null);
                setReviewed(false);
              }
            }}
          />{' '}
          Preview fictional account data with read-only demo consent.
        </label>
        <button className="button primary" disabled={!consent} onClick={load}>
          Load fictional accounts
        </button>
        {demo && result && (
          <>
            <div className="account-list">
              {result.accounts.map(({ account, included, reason }) => (
                <article className="account-row" key={account.id}>
                  <div>
                    <strong>{account.name}</strong>
                    <p className="small muted">
                      {account.provider} · Fictional source · {included ? 'Included' : 'Excluded'}{' '}
                      {reason ? `· ${reason}` : ''}
                    </p>
                    <p className="small muted">
                      As of{' '}
                      {new Date(account.asOf).toLocaleDateString('en-US', { timeZone: 'UTC' })}
                    </p>
                  </div>
                  <strong>
                    {account.balanceCents === null
                      ? 'Balance unavailable'
                      : money(account.balanceCents)}
                  </strong>
                  <label>
                    Classification
                    <select
                      aria-label={`Classification for ${account.name}`}
                      value={account.classification}
                      onChange={(e) => {
                        const value = e.target.value as Classification;
                        setReviewed(false);
                        setDemo({
                          ...demo,
                          batch: {
                            ...demo.batch,
                            accounts: demo.batch.accounts.map((a) =>
                              a.id === account.id
                                ? { ...a, classification: value, reviewed: true }
                                : a,
                            ),
                          },
                        });
                      }}
                    >
                      <option value="unreviewed">Exclude until reviewed</option>
                      <option value="emergency">Emergency cash</option>
                      <option value="investment">Eligible investment</option>
                      <option value="liability">Liability</option>
                    </select>
                  </label>
                  <button
                    className="text-button"
                    onClick={() => {
                      setReviewed(false);
                      setDemo({
                        ...demo,
                        connections: demo.connections.map((c) =>
                          c.id === account.connectionId ? revokeConnection(c, demo.userId) : c,
                        ),
                      });
                    }}
                  >
                    Disconnect fictional {account.provider}
                  </button>
                </article>
              ))}
            </div>
            <ul className="warning-list">
              {result.warnings.map((warning, i) => (
                <li key={i}>{warning}</li>
              ))}
            </ul>
            <div className="stat-row">
              <span>Reviewed emergency cash</span>
              <strong>{money(result.emergencyCashCents)}</strong>
            </div>
            <div className="stat-row">
              <span>Reviewed eligible investments</span>
              <strong>{money(result.eligiblePortfolioCents)}</strong>
            </div>
            <label className="check">
              <input
                type="checkbox"
                checked={reviewed}
                onChange={(e) => setReviewed(e.target.checked)}
              />{' '}
              I reviewed included balances, classifications and exclusions.
            </label>
            <button
              className="button primary"
              disabled={!reviewed || result.requiresReview}
              onClick={() =>
                onApply({
                  eligibleInvestmentsCents: result.eligiblePortfolioCents,
                  emergencySavingsCents: result.emergencyCashCents,
                })
              }
            >
              Apply reviewed fictional balances
            </button>
            <button
              className="text-button"
              onClick={() => {
                setDemo(null);
                setReviewed(false);
                setConsent(false);
              }}
            >
              Disconnect and delete fictional import
            </button>
            <p className="muted small">
              Disconnecting excludes the source from this preview. Already applied hypothetical
              profile values remain editable; no live sync or server storage exists.
            </p>
          </>
        )}
      </section>
      <div className="info-box">
        <strong>Real-account access stays gated.</strong>
        <p>
          Authenticated per-user isolation, encrypted token storage, provider entitlements, explicit
          consent, deletion and revocation tests, privacy review, and founder approval are
          prerequisites. This public demo cannot connect real accounts.
        </p>
      </div>
    </section>
  );
}
