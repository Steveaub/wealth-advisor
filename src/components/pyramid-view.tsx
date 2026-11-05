'use client';

import { type FinancialProfile, type calculateDashboard } from '@/lib/finance';
import { money } from './format';

export function PyramidView({
  profile,
  dashboard,
  onPlan,
}: {
  profile: FinancialProfile;
  dashboard: ReturnType<typeof calculateDashboard>;
  onPlan: () => void;
}) {
  return (
    <>
      <div className="section-title">
        <div>
          <h2>Strong roots. More possibilities.</h2>
          <p className="muted">Three different jobs for your money. Keep them separate.</p>
        </div>
      </div>
      <div className="pyramid-layout">
        <div className="pyramid" aria-label="Financial pyramid">
          <div className="pyramid-operating">
            <span>01 · OPERATING</span>
            <strong>
              {money(profile.monthlyEssentialsCents + profile.monthlyCommittedCents)} /mo
            </strong>
            <small>Essentials + committed costs</small>
          </div>
          <div className="pyramid-stability">
            <span>02 · STABILITY</span>
            <strong>{money(profile.emergencySavingsCents)}</strong>
            <small>Designated emergency cash</small>
          </div>
          <div className="pyramid-investing">
            <span>03 · LONG-TERM INVESTING</span>
            <strong>{money(profile.eligibleInvestmentsCents)}</strong>
            <small>Eligible portfolio · emergency cash excluded</small>
          </div>
        </div>
        <section className="card">
          <h3>Your safety net, explained</h3>
          <div className="stat-row">
            <span>Essential spending</span>
            <strong>{money(profile.monthlyEssentialsCents)}</strong>
          </div>
          <div className="stat-row">
            <span>Other commitments</span>
            <strong>{money(profile.monthlyCommittedCents)}</strong>
          </div>
          <div className="stat-row">
            <span>Retained dining / entertainment</span>
            <strong>
              {money(profile.monthlyDiningEntertainmentCents * profile.retainedDiningFraction)}
            </strong>
          </div>
          <div className="stat-row">
            <span>Monthly emergency budget</span>
            <strong>{money(dashboard.emergency.monthlyEmergencyBudgetCents)}</strong>
          </div>
          <div className="stat-row">
            <span>Chosen reserve target</span>
            <strong>{money(dashboard.emergency.reserveTargetCents)}</strong>
          </div>
          <p className="muted small">
            Discretionary travel is excluded. Medical or work-critical travel belongs in essentials.
            Target months reflect your choice; variable income and dependents warrant context, not
            an automatic crisis label.
          </p>
          <p className="muted small">
            Debt balance: {money(profile.debtCents)}. Required payments belong in committed costs.
            This model does not know interest rates or prioritize debt repayment for you.
          </p>
          <button className="button primary" onClick={onPlan}>
            Explore contribution choices →
          </button>
        </section>
      </div>
    </>
  );
}
