'use client';

import { useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import {
  calculateDashboard,
  calculateFreedom,
  DEMO_PROFILES,
  financialProfileSchema,
  projectSpending,
  type FinancialProfile,
} from '@/lib/finance';
import { Conversation } from './conversation';
import { Connections } from './connections';

type View = 'overview' | 'discover' | 'pyramid' | 'plan' | 'connections';
type Action = {
  scenario: string;
  title: string;
  status: 'selected' | 'completed';
  profileId: string;
  profileSource: FinancialProfile['source'];
};
const money = (cents: number) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(cents / 100);
const months = (value: number | null) =>
  value === null ? 'Not currently refillable' : `${value} ${value === 1 ? 'month' : 'months'}`;
const scenarioTitles: Record<string, string> = {
  'reserve-first': 'Build your buffer',
  split: 'Balance both goals',
  'invest-first': 'Prioritize investing',
};
const nav: { id: View; label: string; symbol: string }[] = [
  { id: 'overview', label: 'Your Freedom', symbol: '◷' },
  { id: 'discover', label: 'Discover', symbol: '✧' },
  { id: 'pyramid', label: 'Your Pyramid', symbol: '△' },
  { id: 'plan', label: 'Your Plan', symbol: '✓' },
  { id: 'connections', label: 'Connections', symbol: '⇄' },
];

export function WealthApp() {
  const [profile, setProfile] = useState<FinancialProfile>({ ...DEMO_PROFILES[1] });
  const [view, setView] = useState<View>('overview');
  const [frame, setFrame] = useState<'current' | 'desired' | 'projected'>('desired');
  const [inflation, setInflation] = useState(3);
  const [growth, setGrowth] = useState(0);
  const storedAction = useSyncExternalStore(subscribeToActions, readAction, () => null);
  const action = parseAction(storedAction);
  const actionMatchesProfile =
    action?.profileId === profile.id && action?.profileSource === profile.source;
  const setAction = (next: Action | null) => {
    try {
      if (next) sessionStorage.setItem('wealth-action', JSON.stringify(next));
      else sessionStorage.removeItem('wealth-action');
    } catch {
      setStorageError(
        'Browser session storage is unavailable. Actions cannot be saved here; enable session storage to track an action.',
      );
    }
    window.dispatchEvent(new Event('wealth-action-change'));
  };
  const [notice, setNotice] = useState('');
  const [storageError, setStorageError] = useState('');
  const [simulate, setSimulate] = useState(false);
  const [monitorConsent, setMonitorConsent] = useState(false);
  const dashboard = calculateDashboard(profile);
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
  function chooseProfile(id: string) {
    const selected = DEMO_PROFILES.find((p) => p.id === id);
    if (selected) {
      setProfile({ ...selected });
      setAction(null);
      setNotice('Fictional profile loaded. Your calculations have updated.');
    }
  }
  function selectAction(id: string) {
    const next: Action = {
      scenario: id,
      title: scenarioTitles[id],
      status: 'selected',
      profileId: profile.id,
      profileSource: profile.source,
    };
    setAction(next);
    setNotice('Action selected for this browser session. No money has moved.');
  }
  function reset() {
    setProfile({ ...DEMO_PROFILES[1] });
    setAction(null);
    setView('overview');
    setFrame('desired');
    setInflation(3);
    setGrowth(0);
    setSimulate(false);
    setMonitorConsent(false);
    setNotice('Demo reset. Session action deleted.');
  }
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <aside className="sidebar">
        <Link className="brand" href="/" aria-label="Wealth Advisor home">
          <span className="brand-mark" aria-hidden="true">
            w<span>→</span>
          </span>
          <span>
            wealth<span className="brand-sub">ADVISOR</span>
          </span>
        </Link>
        <p className="sidebar-label">YOUR FINANCIAL PICTURE</p>
        <nav aria-label="Main navigation">
          {nav.map((item) => (
            <button
              key={item.id}
              className={view === item.id ? 'nav-item active' : 'nav-item'}
              aria-current={view === item.id ? 'page' : undefined}
              onClick={() => {
                setView(item.id);
                setNotice('');
              }}
            >
              <span aria-hidden="true">{item.symbol}</span>
              {item.label}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <span className="small-badge">FICTIONAL DEMO</span>
          <p>
            A little clarity.
            <br />A lot more possibility.
          </p>
          <span className="muted small">
            No accounts connected.
            <br />
            No real money moved.
          </span>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <span className="breadcrumb">Your wealth, in perspective</span>
          <div className="topbar-right">
            <span className="status-dot" /> Fictional data{' '}
            <span className="avatar" aria-label={`Demo persona ${profile.name}`}>
              {profile.name.charAt(0)}
            </span>
          </div>
        </header>
        <main id="main" tabIndex={-1}>
          <div className="page-heading">
            <div>
              <p className="eyebrow">MAKE ROOM FOR WHAT MATTERS</p>
              <h1>Your money, measured in freedom.</h1>
              <p className="lead">
                See where you stand. Explore what’s possible. Take your next step.
              </p>
            </div>
            <button className="button secondary small" onClick={reset}>
              Reset demo
            </button>
          </div>
          <div className="demo-banner">
            <span aria-hidden="true">✧</span>
            <p>
              <strong>A safe place to explore.</strong> All profiles are fictional. Use hypothetical
              amounts only; this demo provides education, not personalized investment advice.
            </p>
          </div>
          <div className="profile-strip">
            <div>
              <span className="avatar pale">{profile.name.charAt(0)}</span>
              <div>
                <strong>{profile.name}’s financial picture</strong>
                <span className="muted small">
                  {profile.source === 'fictional'
                    ? 'Fictional demo profile'
                    : 'Hypothetical user-entered profile'}{' '}
                  ·{' '}
                  {profile.incomeType === 'variable'
                    ? 'Commission income'
                    : `${profile.incomeType} income`}
                </span>
              </div>
            </div>
            <label className="persona-picker">
              Explore a persona
              <select
                aria-label="Demo persona"
                value={profile.source === 'manual' ? 'manual' : profile.id}
                onChange={(e) => chooseProfile(e.target.value)}
              >
                {profile.source === 'manual' && (
                  <option value="manual">Custom hypothetical profile</option>
                )}
                {DEMO_PROFILES.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} — {p.incomeType}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {notice && (
            <p role="status" className="notice">
              {notice}
            </p>
          )}
          {storageError && (
            <p role="alert" className="error">
              {storageError}
            </p>
          )}
          {view === 'overview' && (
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
                  This projection exceeds the supported numeric range. Showing your desired
                  lifestyle model instead. Reduce spending or growth assumptions.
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
                      onChange={(e) => setGrowth(Math.min(20, Math.max(0, Number(e.target.value))))}
                    />
                  </label>
                  <p className="muted small">
                    Spending compounds for 10 years; portfolio held constant. This is a sensitivity
                    scenario, not a forecast.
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
                        Your eligible investments could theoretically fund this much of your annual
                        lifestyle at a {(profile.withdrawalRate * 100).toFixed(1)}% modeled
                        withdrawal rate.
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
                        <span>{Math.round((freedom.fundedMonthsPerYear / 12) * 100)}%</span>
                        <small>of your lifestyle</small>
                      </div>
                    </div>
                  </div>
                  <div className="month-grid" aria-hidden="true">
                    {Array.from({ length: 12 }, (_, i) => (
                      <div
                        key={i}
                        className={
                          i < Math.floor(freedom.cappedFundedMonthsPerYear) ? 'funded' : ''
                        }
                      >
                        {['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'][i]}
                      </div>
                    ))}
                  </div>
                  <p className="hero-footnote">
                    A recurring annual model, separate from emergency cash runway. No guarantee of
                    portfolio survival.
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
                    Eligible portfolio modeled to fund 12 months of this lifestyle per year.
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
                  <button className="text-button" onClick={() => setView('discover')}>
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
                    {dashboard.emergency.emergencyRunwayMonths.toFixed(1)} <span>months</span>
                  </p>
                  <p className="muted">
                    Emergency cash runway at a reduced{' '}
                    {money(dashboard.emergency.monthlyEmergencyBudgetCents)}/month budget.
                  </p>
                  <button className="text-button" onClick={() => setView('pyramid')}>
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
                    Reserve shortfall against your chosen {profile.emergencyTargetMonths}-month
                    target. Your target stays your choice.
                  </p>
                  <button className="text-button" onClick={() => setView('plan')}>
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
                  <button className="button primary" onClick={() => setView('plan')}>
                    Make your plan <span aria-hidden="true">→</span>
                  </button>
                  <span className="small muted">A plan selection never moves money.</span>
                </section>
              </div>
              <details className="assumptions">
                <summary>How the model works & what it leaves out</summary>
                <p>
                  Annual portfolio funding = eligible investments × modeled withdrawal rate. Funded
                  months = annual funding ÷ (annual lifestyle spending ÷ 12). Emergency reserves are
                  excluded from eligible investments.
                </p>
                <p>
                  4% is illustrative, not a promise of indefinite safety. Taxes, withdrawal horizon,
                  inflation, market risk, sequence of returns, fees and account restrictions affect
                  outcomes. Restricted assets and emergency cash must be excluded manually.
                  Projections are educational scenarios.
                </p>
                <p>
                  Try rates:{' '}
                  {[0.03, 0.04, 0.05].map((rate) => (
                    <span className="sensitivity" key={rate}>
                      {rate * 100}% →{' '}
                      {safeSensitivity(annualSpend, profile.eligibleInvestmentsCents, rate)}
                    </span>
                  ))}
                </p>
              </details>
            </>
          )}
          {view === 'discover' && (
            <>
              <section className="section-title">
                <div>
                  <h2>Start with your picture</h2>
                  <p className="muted">
                    Edit hypothetical inputs. Only an explicit save changes the calculations.
                  </p>
                </div>
              </section>
              <ProfileForm
                key={`${profile.id}-${profile.source}`}
                profile={profile}
                onSave={(next) => {
                  setProfile(next);
                  setAction(null);
                  setNotice('Hypothetical profile saved. Dashboard and pyramid recalculated.');
                }}
              />
              <Conversation />
            </>
          )}
          {view === 'pyramid' && (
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
                      {money(
                        profile.monthlyDiningEntertainmentCents * profile.retainedDiningFraction,
                      )}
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
                    Discretionary travel is excluded. Medical or work-critical travel belongs in
                    essentials. Target months reflect your choice; variable income and dependents
                    warrant context, not an automatic crisis label.
                  </p>
                  <p className="muted small">
                    Debt balance: {money(profile.debtCents)}. Required payments belong in committed
                    costs. This model does not know interest rates or prioritize debt repayment for
                    you.
                  </p>
                  <button className="button primary" onClick={() => setView('plan')}>
                    Explore contribution choices →
                  </button>
                </section>
              </div>
            </>
          )}
          {view === 'plan' && (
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
                  Monthly surplus available: {money(profile.monthlySavingsCents)}. Reserve
                  shortfall: {money(dashboard.emergency.shortfallCents)}.{' '}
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
                      {actionMatchesProfile && action?.scenario === s.id
                        ? 'Selected'
                        : 'Choose this plan'}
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
                        {action.status === 'completed'
                          ? 'Completed by you'
                          : 'Selected — not executed'}
                      </span>
                    </p>
                    <p className="muted">
                      Review your budget and decide whether this allocation suits you. No bank
                      instruction has been created.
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
                    Choose a contribution scenario above to track a next action in this browser
                    session.
                  </p>
                )}
              </section>
              <section className="card simulation">
                <h3>A thoughtful check-in</h3>
                <p className="muted">
                  A clearly simulated example. No accounts are monitored and no notifications are
                  sent.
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
                    Demo check-in: one lower paycheck is not evidence of distress. Is this expected
                    for your income pattern? Review upcoming bills before changing a plan.
                  </p>
                )}
              </section>
            </>
          )}
          {view === 'connections' && (
            <Connections
              onApply={(values) => {
                setProfile({ ...profile, ...values, source: 'manual' });
                setAction(null);
                setNotice(
                  'Reviewed fictional fixture balances applied. No real accounts connected.',
                );
              }}
            />
          )}
          <footer>
            <span>wealth advisor</span>
            <p>Clarity before action. Fictional demo · USD · Educational models only.</p>
            <span className="small muted">No trades. No transfers. Your choice, always.</span>
          </footer>
        </main>
      </div>
    </div>
  );
}

type NumericKey = {
  [K in keyof FinancialProfile]: FinancialProfile[K] extends number ? K : never;
}[keyof FinancialProfile];
const fields: {
  key: NumericKey;
  label: string;
  kind?: 'rate' | 'fraction' | 'number';
  hint?: string;
}[] = [
  { key: 'annualCurrentSpendingCents', label: 'Current annual lifestyle ($)' },
  { key: 'annualDesiredSpendingCents', label: 'Desired annual lifestyle ($)' },
  {
    key: 'eligibleInvestmentsCents',
    label: 'Eligible investments ($)',
    hint: 'Exclude emergency cash, restricted or inaccessible assets.',
  },
  { key: 'emergencySavingsCents', label: 'Emergency cash ($)' },
  { key: 'monthlyIncomeCents', label: 'Monthly take-home income ($)' },
  { key: 'monthlyEssentialsCents', label: 'Monthly essentials ($)' },
  {
    key: 'monthlyCommittedCents',
    label: 'Other monthly commitments ($)',
    hint: 'Include required debt payments; exclude amounts already in essentials.',
  },
  { key: 'monthlyDiningEntertainmentCents', label: 'Monthly dining and entertainment ($)' },
  { key: 'monthlyDiscretionaryTravelCents', label: 'Monthly discretionary travel ($)' },
  {
    key: 'monthlySavingsCents',
    label: 'Monthly available surplus ($)',
    hint: 'After all spending and obligations; not gross income.',
  },
  {
    key: 'upcomingCommitmentsCents',
    label: 'Upcoming known costs ($)',
    hint: 'Additional costs to earmark before new contributions.',
  },
  { key: 'debtCents', label: 'Outstanding debt ($)' },
  { key: 'emergencyTargetMonths', label: 'Chosen emergency target (months)', kind: 'number' },
  { key: 'withdrawalRate', label: 'Modeled withdrawal rate (%)', kind: 'rate' },
  {
    key: 'retainedDiningFraction',
    label: 'Dining retained in emergency budget (%)',
    kind: 'fraction',
  },
  { key: 'dependents', label: 'Dependents', kind: 'number' },
];
function ProfileForm({
  profile,
  onSave,
}: {
  profile: FinancialProfile;
  onSave: (profile: FinancialProfile) => void;
}) {
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      fields.map((f) => [
        f.key,
        String(
          f.kind === 'rate' || f.kind === 'fraction'
            ? profile[f.key] * 100
            : f.kind === 'number'
              ? profile[f.key]
              : profile[f.key] / 100,
        ),
      ]),
    ),
  );
  const [incomeType, setIncomeType] = useState<FinancialProfile['incomeType']>(profile.incomeType);
  const [error, setError] = useState('');
  function save(event: React.FormEvent) {
    event.preventDefault();
    const next: Record<string, unknown> = { ...profile, source: 'manual', incomeType };
    for (const f of fields) {
      if (!draft[f.key].trim()) {
        setError(`${f.label} is required.`);
        return;
      }
      const n = Number(draft[f.key]);
      next[f.key] =
        f.kind === 'rate' || f.kind === 'fraction'
          ? n / 100
          : f.kind === 'number'
            ? n
            : Math.round(n * 100);
    }
    const parsed = financialProfileSchema.safeParse(next);
    if (!parsed.success) {
      setError(
        'Check your inputs: ' +
          parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      );
      return;
    }
    try {
      calculateDashboard(parsed.data);
    } catch {
      setError(
        'These amounts exceed the model’s supported range. Use smaller hypothetical values.',
      );
      return;
    }
    const expenses =
      parsed.data.monthlyEssentialsCents +
      parsed.data.monthlyCommittedCents +
      parsed.data.monthlyDiningEntertainmentCents +
      parsed.data.monthlyDiscretionaryTravelCents;
    if (parsed.data.monthlySavingsCents > Math.max(0, parsed.data.monthlyIncomeCents - expenses)) {
      setError(
        'Available surplus exceeds take-home income after the listed expenses. Adjust income, costs, or surplus.',
      );
      return;
    }
    setError('');
    onSave(parsed.data);
  }
  return (
    <form className="card profile-form" onSubmit={save}>
      <div className="form-grid">
        {fields.map((f) => (
          <label key={f.key}>
            {f.label}
            <input
              aria-label={f.label}
              type="number"
              step={f.kind === 'number' ? '1' : '0.01'}
              value={draft[f.key]}
              min="0"
              max={f.kind === 'rate' || f.kind === 'fraction' ? 100 : undefined}
              required
              onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
            />
            {f.hint && <small className="muted">{f.hint}</small>}
          </label>
        ))}
        <label>
          Income pattern
          <select
            value={incomeType}
            onChange={(e) => setIncomeType(e.target.value as FinancialProfile['incomeType'])}
          >
            <option value="salary">Salary</option>
            <option value="variable">Commission / variable</option>
            <option value="seasonal">Seasonal</option>
            <option value="mixed">Mixed</option>
          </select>
        </label>
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <button className="button primary" type="submit">
        Save hypothetical profile
      </button>
      <span className="muted small form-note">
        Amounts stay in page memory. No profile is sent to a server.
      </span>
    </form>
  );
}

function subscribeToActions(callback: () => void) {
  window.addEventListener('wealth-action-change', callback);
  window.addEventListener('storage', callback);
  return () => {
    window.removeEventListener('wealth-action-change', callback);
    window.removeEventListener('storage', callback);
  };
}
function readAction() {
  try {
    return sessionStorage.getItem('wealth-action');
  } catch {
    return null;
  }
}
function parseAction(raw: string | null): Action | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return v &&
      typeof v.scenario === 'string' &&
      Object.hasOwn(scenarioTitles, v.scenario) &&
      typeof v.title === 'string' &&
      v.title === scenarioTitles[v.scenario] &&
      (v.status === 'selected' || v.status === 'completed') &&
      typeof v.profileId === 'string' &&
      (v.profileSource === 'fictional' || v.profileSource === 'manual')
      ? v
      : null;
  } catch {
    return null;
  }
}
function safeProjection(profile: FinancialProfile, inflation: number, growth: number) {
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
