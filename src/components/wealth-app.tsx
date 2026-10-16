'use client';
import { useState } from 'react';
import Link from 'next/link';
import {
  calculateDashboard,
  DEMO_PROFILES,
  type FinancialProfile,
} from '@/lib/finance';
import { FreedomDashboard } from './freedom-dashboard';

export function WealthApp() {
  const [profile, setProfile] = useState<FinancialProfile>({
    ...DEMO_PROFILES[1],
  });
  const [frame, setFrame] = useState<'current' | 'desired' | 'projected'>(
    'desired',
  );
  const [inflation, setInflation] = useState(3);
  const [growth, setGrowth] = useState(0);
  const dashboard = calculateDashboard(profile);
  function reset() {
    setProfile({ ...DEMO_PROFILES[1] });
    setFrame('desired');
    setInflation(3);
    setGrowth(0);
  }
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <aside className="sidebar">
        <Link className="brand" href="/" aria-label="Wealth Advisor home">
          wealth ADVISOR
        </Link>
        <p className="sidebar-label">YOUR FINANCIAL PICTURE</p>
        <span className="small-badge">FICTIONAL DEMO</span>
        <p>No accounts connected. No real money moved.</p>
      </aside>
      <div className="workspace">
        <header className="topbar">
          Your wealth, in perspective · Fictional data
        </header>
        <main id="main" tabIndex={-1}>
          <div className="page-heading">
            <div>
              <p className="eyebrow">MAKE ROOM FOR WHAT MATTERS</p>
              <h1>Your money, measured in freedom.</h1>
              <p className="lead">
                See where you stand. Explore what’s possible.
              </p>
            </div>
            <button className="button secondary small" onClick={reset}>
              Reset demo
            </button>
          </div>
          <div className="demo-banner">
            <p>
              <strong>A safe place to explore.</strong> All profiles are
              fictional. Use hypothetical amounts only; this demo provides
              education, not personalized investment advice.
            </p>
          </div>
          <div className="profile-strip">
            <strong>{profile.name}’s financial picture</strong>
            <label className="persona-picker">
              Explore a persona
              <select
                aria-label="Demo persona"
                value={profile.id}
                onChange={(event) => {
                  const next = DEMO_PROFILES.find(
                    (p) => p.id === event.target.value,
                  );
                  if (next) setProfile({ ...next });
                }}
              >
                {DEMO_PROFILES.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} — {p.incomeType}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <FreedomDashboard
            profile={profile}
            dashboard={dashboard}
            action={null}
            frame={frame}
            setFrame={setFrame}
            inflation={inflation}
            setInflation={setInflation}
            growth={growth}
            setGrowth={setGrowth}
          />
          <footer>
            <span>wealth advisor</span>
            <p>
              Clarity before action. Fictional demo · USD · Educational models
              only.
            </p>
            <span>No trades. No transfers. Your choice, always.</span>
          </footer>
        </main>
      </div>
    </div>
  );
}
