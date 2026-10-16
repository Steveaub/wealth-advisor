'use client';

import {
  calculateFreedom,
  projectSpending,
  type calculateDashboard,
  type FinancialProfile,
} from '@/lib/finance';
import { money } from './format';
import type { Action } from './plan-contracts';

export function FreedomDashboard({
  profile,
  dashboard,
  action,
  frame,
  setFrame,
  inflation,
  setInflation,
  growth,
  setGrowth,
  onNavigate,
  availableViews,
}: {
  profile: FinancialProfile;
  dashboard: ReturnType<typeof calculateDashboard>;
  action: Action | null;
  frame: 'current' | 'desired' | 'projected';
  setFrame: (frame: 'current' | 'desired' | 'projected') => void;
  inflation: number;
  setInflation: (value: number) => void;
  growth: number;
  setGrowth: (value: number) => void;
  onNavigate?: (view: 'discover' | 'pyramid' | 'plan') => void;
  availableViews?: Array<'discover' | 'pyramid' | 'plan'>;
}) {
  const projection = safeProjection(profile, inflation, growth);
  const freedom =
    frame === 'current'
      ? dashboard.current
      : frame === 'projected' && projection
        ? projection.freedom
        : dashboard.desired;
  const annualSpend =
    frame === 'current'
      ? profile.annualCurrentSpendingCents
      : frame === 'projected' && projection
        ? projection.spending
        : profile.annualDesiredSpendingCents;
  return (
    <>
      <div className="section-title">
        <h2>Your freedom, today</h2>
        <span className="tag">MODEL-BASED ESTIMATE</span>
      </div>
      <div className="segmented" aria-label="Lifestyle perspective">
        {(['current', 'desired', 'projected'] as const).map((value) => (
          <button
            key={value}
            aria-pressed={frame === value}
            className={frame === value ? 'selected' : ''}
            onClick={() => setFrame(value)}
          >
            {value === 'current'
              ? 'Current lifestyle'
              : value === 'desired'
                ? 'Desired lifestyle'
                : '10-year spending scenario'}
          </button>
        ))}
      </div>
      {frame === 'projected' && !projection && (
        <p className="error" role="alert">
          This projection exceeds the supported numeric range. Showing your
          desired lifestyle model instead. Reduce spending or growth
          assumptions.
        </p>
      )}
      {frame === 'projected' && (
        <div className="projection-controls">
          <label>
            Annual inflation (%)
            <input
              type="number"
              min="0"
              max="20"
              value={inflation}
              onChange={(e) =>
                setInflation(Math.min(20, Math.max(0, Number(e.target.value))))
              }
            />
          </label>
          <label>
            Annual lifestyle growth (%)
            <input
              type="number"
              min="0"
              max="20"
              value={growth}
              onChange={(e) =>
                setGrowth(Math.min(20, Math.max(0, Number(e.target.value))))
              }
            />
          </label>
          <p className="muted small">
            Spending compounds for 10 years; portfolio held constant. This is a
            sensitivity scenario, not a forecast.
          </p>
        </div>
      )}
      <div className="overview-grid">
        <section className="freedom-card" aria-labelledby="freedom-title">
          <div className="card-overline">
            <span id="freedom-title">INVESTMENT-FUNDED LIFESTYLE</span>
            <span aria-hidden="true">→</span>
          </div>
          <div className="freedom-content">
            <div>
              <p className="hero-number">
                <span data-testid="funded-months">
                  {freedom.fundedMonthsPerYear.toFixed(1)}
                </span>
                <span className="hero-unit"> / 12</span>
              </p>
              <h3>funded months each year</h3>
              <p className="hero-description">
                Your eligible investments could theoretically fund this much of
                your annual lifestyle at a{' '}
                {(profile.withdrawalRate * 100).toFixed(1)}% modeled withdrawal
                rate.
              </p>
            </div>
            <div
              className="freedom-ring"
              role="progressbar"
              aria-label="Annual lifestyle funding progress"
              aria-valuemin={0}
              aria-valuemax={12}
              aria-valuenow={freedom.cappedFundedMonthsPerYear}
              style={
                {
                  '--progress': `${(freedom.cappedFundedMonthsPerYear / 12) * 100}%`,
                } as React.CSSProperties
              }
            >
              <div>
                <span>
                  {Math.round((freedom.fundedMonthsPerYear / 12) * 100)}%
                </span>
                <small>of your lifestyle</small>
              </div>
            </div>
          </div>
          <div className="month-grid" aria-hidden="true">
            {Array.from({ length: 12 }, (_, i) => (
              <div
                key={i}
                className={
                  i < Math.floor(freedom.cappedFundedMonthsPerYear)
                    ? 'funded'
                    : ''
                }
              >
                {
                  ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'][
                    i
                  ]
                }
              </div>
            ))}
          </div>
          <p className="hero-footnote">
            A recurring annual model, separate from emergency cash runway. No
            guarantee of portfolio survival.
          </p>
        </section>
        <section className="card target-card">
          <span className="card-icon" aria-hidden="true">
            ◎
          </span>
          <h3>Your full-freedom target</h3>
          <p className="target-number" data-testid="target-portfolio">
            {money(freedom.targetPortfolioCents)}
          </p>
          <p className="muted">
            Eligible portfolio modeled to fund 12 months of this lifestyle per
            year.
          </p>
          <div className="stat-row">
            <span>Annual lifestyle</span>
            <strong>{money(annualSpend)}</strong>
          </div>
          <div className="stat-row">
            <span>Eligible investments</span>
            <strong>{money(profile.eligibleInvestmentsCents)}</strong>
          </div>
          <div className="stat-row">
            <span>Portfolio gap</span>
            <strong>{money(freedom.fundingGapCents)}</strong>
          </div>
          <button
            className="text-button"
            disabled={
              !onNavigate ||
              (availableViews !== undefined &&
                !availableViews.includes('discover'))
            }
            onClick={() => onNavigate?.('discover')}
          >
            Explore your assumptions <span aria-hidden="true">→</span>
          </button>
        </section>
      </div>
      <div className="three-grid supporting">
        <section className="card">
          <div className="mini-heading">
            <span className="card-icon sand" aria-hidden="true">
              ◴
            </span>
            <span className="tag">SEPARATE CASH METRIC</span>
          </div>
          <h3>Room to breathe</h3>
          <p className="metric" data-testid="runway">
            {dashboard.emergency.emergencyRunwayMonths.toFixed(1)}{' '}
            <span>months</span>
          </p>
          <p className="muted">
            Emergency cash runway at a reduced{' '}
            {money(dashboard.emergency.monthlyEmergencyBudgetCents)}/month
            budget.
          </p>
          <button
            className="text-button"
            disabled={
              !onNavigate ||
              (availableViews !== undefined &&
                !availableViews.includes('pyramid'))
            }
            onClick={() => onNavigate?.('pyramid')}
          >
            See your safety net →
          </button>
        </section>
        <section className="card">
          <span className="card-icon lavender" aria-hidden="true">
            △
          </span>
          <h3>A stronger foundation</h3>
          <p className="metric">{money(dashboard.emergency.shortfallCents)}</p>
          <p className="muted">
            Reserve shortfall against your chosen{' '}
            {profile.emergencyTargetMonths}-month target. Your target stays your
            choice.
          </p>
          <button
            className="text-button"
            disabled={
              !onNavigate ||
              (availableViews !== undefined && !availableViews.includes('plan'))
            }
            onClick={() => onNavigate?.('plan')}
          >
            Compare your options →
          </button>
        </section>
        <section className="card next-step">
          <span className="card-icon" aria-hidden="true">
            →
          </span>
          <h3>One step, with intention</h3>
          <p className="muted">
            {action
              ? `Your selected action: ${action.title}.`
              : 'Compare building your cash buffer with investing future surplus. Pick a next step you can follow through on.'}
          </p>
          <button
            className="button primary"
            disabled={
              !onNavigate ||
              (availableViews !== undefined && !availableViews.includes('plan'))
            }
            onClick={() => onNavigate?.('plan')}
          >
            Make your plan <span aria-hidden="true">→</span>
          </button>
          <span className="small muted">
            A plan selection never moves money.
          </span>
        </section>
      </div>
      <details className="assumptions">
        <summary>How the model works & what it leaves out</summary>
        <p>
          Annual portfolio funding = eligible investments × modeled withdrawal
          rate. Funded months = annual funding ÷ (annual lifestyle spending ÷
          12). Emergency reserves are excluded from eligible investments.
        </p>
        <p>
          4% is illustrative, not a promise of indefinite safety. Taxes,
          withdrawal horizon, inflation, market risk, sequence of returns, fees
          and account restrictions affect outcomes. Restricted assets and
          emergency cash must be excluded manually. Projections are educational
          scenarios.
        </p>
        <p>
          Try rates:{' '}
          {[0.03, 0.04, 0.05].map((rate) => (
            <span className="sensitivity" key={rate}>
              {rate * 100}% →{' '}
              {safeSensitivity(
                annualSpend,
                profile.eligibleInvestmentsCents,
                rate,
              )}
            </span>
          ))}
        </p>
      </details>
    </>
  );
}

function safeProjection(
  profile: FinancialProfile,
  inflation: number,
  growth: number,
) {
  try {
    const spending = projectSpending({
      annualSpendingCents: profile.annualDesiredSpendingCents,
      years: 10,
      inflationRate: inflation / 100,
      lifestyleGrowthRate: growth / 100,
    }).projectedAnnualSpendingCents;
    return {
      spending,
      freedom: calculateFreedom({
        annualSpendingCents: spending,
        eligibleInvestmentsCents: profile.eligibleInvestmentsCents,
        withdrawalRate: profile.withdrawalRate,
      }),
    };
  } catch {
    return null;
  }
}
function safeSensitivity(
  annualSpendingCents: number,
  eligibleInvestmentsCents: number,
  withdrawalRate: number,
) {
  try {
    return `${calculateFreedom({ annualSpendingCents, eligibleInvestmentsCents, withdrawalRate }).fundedMonthsPerYear.toFixed(1)} months/year`;
  } catch {
    return 'Outside supported range';
  }
}
