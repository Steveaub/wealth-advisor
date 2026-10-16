"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import {
  calculateDashboard,
  DEMO_PROFILES,
  type FinancialProfile,
} from "@/lib/finance";
import { Connections } from "./connections";
import { ProfileForm } from "./profile-form";
import { FreedomDashboard } from "./freedom-dashboard";
import { PyramidView } from "./pyramid-view";
import { PlanView, scenarioTitles, type Action } from "./plan-view";

type View = "overview" | "discover" | "pyramid" | "plan" | "connections";
const nav: { id: View; label: string; symbol: string }[] = [
  { id: "overview", label: "Your Freedom", symbol: "◷" },
  { id: "discover", label: "Discover", symbol: "✧" },
  { id: "pyramid", label: "Your Pyramid", symbol: "△" },
  { id: "plan", label: "Your Plan", symbol: "✓" },
  { id: "connections", label: "Connections", symbol: "⇄" },
];

export function WealthApp() {
  const [profile, setProfile] = useState<FinancialProfile>({
    ...DEMO_PROFILES[1],
  });
  const [view, setView] = useState<View>("overview");
  const [frame, setFrame] = useState<"current" | "desired" | "projected">(
    "desired",
  );
  const [inflation, setInflation] = useState(3);
  const [growth, setGrowth] = useState(0);
  const storedAction = useSyncExternalStore(
    subscribeToActions,
    readAction,
    () => null,
  );
  const action = parseAction(storedAction);
  const actionMatchesProfile =
    action?.profileId === profile.id &&
    action?.profileSource === profile.source;
  const setAction = (next: Action | null) => {
    try {
      if (next) sessionStorage.setItem("wealth-action", JSON.stringify(next));
      else sessionStorage.removeItem("wealth-action");
    } catch {
      setStorageError(
        "Browser session storage is unavailable. Actions cannot be saved here; enable session storage to track an action.",
      );
    }
    window.dispatchEvent(new Event("wealth-action-change"));
  };
  const [notice, setNotice] = useState("");
  const [storageError, setStorageError] = useState("");
  const [simulate, setSimulate] = useState(false);
  const [monitorConsent, setMonitorConsent] = useState(false);
  const dashboard = calculateDashboard(profile);
  function chooseProfile(id: string) {
    const selected = DEMO_PROFILES.find((p) => p.id === id);
    if (selected) {
      setProfile({ ...selected });
      setAction(null);
      setNotice("Fictional profile loaded. Your calculations have updated.");
    }
  }
  function selectAction(id: string) {
    const next: Action = {
      scenario: id,
      title: scenarioTitles[id],
      status: "selected",
      profileId: profile.id,
      profileSource: profile.source,
    };
    setAction(next);
    setNotice("Action selected for this browser session. No money has moved.");
  }
  function reset() {
    setProfile({ ...DEMO_PROFILES[1] });
    setAction(null);
    setView("overview");
    setFrame("desired");
    setInflation(3);
    setGrowth(0);
    setSimulate(false);
    setMonitorConsent(false);
    setNotice("Demo reset. Session action deleted.");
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
              className={view === item.id ? "nav-item active" : "nav-item"}
              aria-current={view === item.id ? "page" : undefined}
              onClick={() => {
                setView(item.id);
                setNotice("");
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
            <span className="status-dot" /> Fictional data{" "}
            <span
              className="avatar"
              aria-label={`Demo persona ${profile.name}`}
            >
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
                See where you stand. Explore what’s possible. Take your next
                step.
              </p>
            </div>
            <button className="button secondary small" onClick={reset}>
              Reset demo
            </button>
          </div>
          <div className="demo-banner">
            <span aria-hidden="true">✧</span>
            <p>
              <strong>A safe place to explore.</strong> All profiles are
              fictional. Use hypothetical amounts only; this demo provides
              education, not personalized investment advice.
            </p>
          </div>
          <div className="profile-strip">
            <div>
              <span className="avatar pale">{profile.name.charAt(0)}</span>
              <div>
                <strong>{profile.name}’s financial picture</strong>
                <span className="muted small">
                  {profile.source === "fictional"
                    ? "Fictional demo profile"
                    : "Hypothetical user-entered profile"}{" "}
                  ·{" "}
                  {profile.incomeType === "variable"
                    ? "Commission income"
                    : `${profile.incomeType} income`}
                </span>
              </div>
            </div>
            <label className="persona-picker">
              Explore a persona
              <select
                aria-label="Demo persona"
                value={profile.source === "manual" ? "manual" : profile.id}
                onChange={(e) => chooseProfile(e.target.value)}
              >
                {profile.source === "manual" && (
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
          {view === "overview" && (
            <FreedomDashboard
              profile={profile}
              dashboard={dashboard}
              action={action}
              frame={frame}
              setFrame={setFrame}
              inflation={inflation}
              setInflation={setInflation}
              growth={growth}
              setGrowth={setGrowth}
              onNavigate={setView}
            />
          )}
          {view === "discover" && (
            <>
              <section className="section-title">
                <div>
                  <h2>Start with your picture</h2>
                  <p className="muted">
                    Edit hypothetical inputs. Only an explicit save changes the
                    calculations.
                  </p>
                </div>
              </section>
              <ProfileForm
                key={`${profile.id}-${profile.source}`}
                profile={profile}
                onSave={(next) => {
                  setProfile(next);
                  setAction(null);
                  setNotice(
                    "Hypothetical profile saved. Dashboard and pyramid recalculated.",
                  );
                }}
              />
            </>
          )}
          {view === "pyramid" && (
            <PyramidView
              profile={profile}
              dashboard={dashboard}
              onPlan={() => setView("plan")}
            />
          )}
          {view === "plan" && (
            <PlanView
              profile={profile}
              dashboard={dashboard}
              action={action}
              actionMatchesProfile={actionMatchesProfile}
              selectAction={selectAction}
              setAction={setAction}
              simulate={simulate}
              setSimulate={setSimulate}
              monitorConsent={monitorConsent}
              setMonitorConsent={setMonitorConsent}
            />
          )}
          {view === "connections" && (
            <Connections
              onApply={(values) => {
                setProfile({ ...profile, ...values, source: "manual" });
                setAction(null);
                setNotice(
                  "Reviewed fictional fixture balances applied. No real accounts connected.",
                );
              }}
            />
          )}
          <footer>
            <span>wealth advisor</span>
            <p>
              Clarity before action. Fictional demo · USD · Educational models
              only.
            </p>
            <span className="small muted">
              No trades. No transfers. Your choice, always.{" "}
            </span>
          </footer>
        </main>
      </div>
    </div>
  );
}

function subscribeToActions(callback: () => void) {
  window.addEventListener("wealth-action-change", callback);
  window.addEventListener("storage", callback);
  return () => {
    window.removeEventListener("wealth-action-change", callback);
    window.removeEventListener("storage", callback);
  };
}
function readAction() {
  try {
    return sessionStorage.getItem("wealth-action");
  } catch {
    return null;
  }
}
function parseAction(raw: string | null): Action | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return v &&
      typeof v.scenario === "string" &&
      Object.hasOwn(scenarioTitles, v.scenario) &&
      typeof v.title === "string" &&
      v.title === scenarioTitles[v.scenario] &&
      (v.status === "selected" || v.status === "completed") &&
      typeof v.profileId === "string" &&
      (v.profileSource === "fictional" || v.profileSource === "manual")
      ? v
      : null;
  } catch {
    return null;
  }
}
