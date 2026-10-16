'use client';

import { type FinancialProfile, type calculateDashboard } from '@/lib/finance';
import { money, months } from './format';

export type Action = {
  scenario: string;
  title: string;
  status: 'selected' | 'completed';
  profileId: string;
  profileSource: FinancialProfile['source'];
};
export const scenarioTitles: Record<string, string> = {
  'reserve-first': 'Build your buffer',
  split: 'Balance both goals',
  'invest-first': 'Prioritize investing',
};

export function PlanView({
  profile,
  dashboard,
  action,
  actionMatchesProfile,
  selectAction,
  setAction,
  simulate,
  setSimulate,
  monitorConsent,
  setMonitorConsent,
}: {
  profile: FinancialProfile;
  dashboard: ReturnType<typeof calculateDashboard>;
  action: Action | null;
  actionMatchesProfile: boolean;
  selectAction: (id: string) => void;
  setAction: (action: Action | null) => void;
  simulate: boolean;
  setSimulate: (value: boolean) => void;
  monitorConsent: boolean;
  setMonitorConsent: (value: boolean) => void;
}) {
  return (
    <>
      <div className="section-title">
        <div>
          <h2>A next step that fits your life</h2>
          <p className="muted">
            Compare future contributions. Nothing here initiates a transfer or trade.
          </p>
        </div>
      </div>
      <div className="info-box">
        <strong>Start with the obligations you know.</strong>
        <p>
          {profile.upcomingCommitmentsCents > 0
            ? `${money(profile.upcomingCommitmentsCents)} in upcoming commitments is earmarked first from your declared surplus. `
            : ''}
          Monthly surplus available: {money(profile.monthlySavingsCents)}. Reserve shortfall:{' '}
          {money(dashboard.emergency.shortfallCents)}.{' '}
          {profile.incomeType === 'variable'
            ? 'Commission income varies; stress-test the surplus rather than relying on one strong month.'
            : ''}
        </p>
      </div>
      <p className="recommendation">
        <strong>Suggested starting point:</strong>{' '}
        {dashboard.emergency.shortfallCents > 0
          ? 'Compare buffer-first when your priority is closing a reserve gap; the split plan preserves some investing. Review debt rates and upcoming obligations before choosing.'
          : 'Your chosen reserve target is funded. All three scenarios direct future available surplus to investments after known commitments; consider debt and access needs first.'}{' '}
        This is an educational rule, not individualized investment advice.
      </p>
      <div className="three-grid scenario-grid">
        {dashboard.scenarios.map((s) => (
          <section
            key={s.id}
            className={`card scenario ${actionMatchesProfile && action?.scenario === s.id ? 'chosen' : ''}`}
          >
            <span className="tag">
              {s.id === 'split'
                ? 'BALANCED ALTERNATIVE'
                : s.id === 'reserve-first'
                  ? 'BUFFER FIRST'
                  : 'LONG-TERM FOCUS'}
            </span>
            <h3>{scenarioTitles[s.id]}</h3>
            <p className="metric">
              {money(s.reserveContributionCents)}
              <span> / month</span>
            </p>
            <p className="muted">toward your reserve, after known commitments.</p>
            <div className="stat-row">
              <span>To investments</span>
              <strong>{money(s.investmentContributionCents)}/mo</strong>
            </div>
            <div className="stat-row">
              <span>Estimated buffer refill</span>
              <strong>{months(s.refillMonths)}</strong>
            </div>
            <p className="muted small">
              Constant surplus; no assumed investment returns, interest, inflation or new
              emergencies.
            </p>
            <button
              className={`button ${actionMatchesProfile && action?.scenario === s.id ? 'primary' : 'secondary'}`}
              onClick={() => selectAction(s.id)}
            >
              {actionMatchesProfile && action?.scenario === s.id ? 'Selected' : 'Choose this plan'}
            </button>
          </section>
        ))}
      </div>
      <section className="card action-card">
        <h3>Your follow-through</h3>
        {action ? (
          <>
            <p>
              <strong>{action.title}</strong> ·{' '}
              {!actionMatchesProfile && (
                <span>
                  Saved for other hypothetical inputs that were not retained — review before
                  using.{' '}
                </span>
              )}{' '}
              <span data-testid="action-status">
                {action.status === 'completed' ? 'Completed by you' : 'Selected — not executed'}
              </span>
            </p>
            <p className="muted">
              Review your budget and decide whether this allocation suits you. No bank instruction
              has been created.
            </p>
            <button
              className="button primary"
              disabled={action.status === 'completed'}
              onClick={() => {
                const next = { ...action, status: 'completed' as const };
                setAction(next);
              }}
            >
              Mark action complete
            </button>
            <button
              className="text-button"
              onClick={() => {
                setAction(null);
              }}
            >
              Delete action
            </button>
          </>
        ) : (
          <p className="muted">
            Choose a contribution scenario above to track a next action in this browser session.
          </p>
        )}
      </section>
      <section className="card simulation">
        <h3>A thoughtful check-in</h3>
        <p className="muted">
          A clearly simulated example. No accounts are monitored and no notifications are sent.
        </p>
        <label className="check">
          <input
            type="checkbox"
            checked={monitorConsent}
            onChange={(e) => {
              setMonitorConsent(e.target.checked);
              setSimulate(false);
            }}
          />{' '}
          Show a simulated income check-in
        </label>
        <button
          className="button secondary"
          disabled={!monitorConsent}
          onClick={() => setSimulate(true)}
        >
          Simulate one lower paycheck
        </button>
        {simulate && (
          <p role="status" className="notice">
            Demo check-in: one lower paycheck is not evidence of distress. Is this expected for your
            income pattern? Review upcoming bills before changing a plan.
          </p>
        )}
      </section>
    </>
  );
}
