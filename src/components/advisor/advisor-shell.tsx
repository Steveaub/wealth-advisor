'use client';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { compareHome } from '@/lib/state/compare';
import { useAppStore } from '@/lib/state/use-app-store';
import { TEST_IDS } from '@/lib/testids';
import styles from './advisor.module.css';
import { ChatPane } from './chat-pane';
import { Landing, type Entry } from './landing';
import { PicturePane } from './picture-pane';
import { opener, pictureModel, type PictureModel } from './picture-model';
import { findingText, whatChanged } from './plan-model';
import { PlanPane, proposeScenario } from './plan-pane';
import type { AdvisorTurn } from '@/lib/advisor/contracts';
import { QuickNumbersCard } from './quick-numbers-card';
import { WhatChanged, type Change } from './what-changed';

type Tab = 'chat' | 'picture' | 'plan';
const TABS: { id: Tab; label: string }[] = [
  { id: 'chat', label: 'Chat' },
  { id: 'picture', label: 'Picture' },
  { id: 'plan', label: 'Plan' },
];

/**
 * The Tier 1 advisor shell (spec §2.4): landing (S1), then Chat / Picture / Plan side by side on
 * desktop and as tabs on a phone. All figures come from the derived engine snapshot.
 */
export function AdvisorShell() {
  const { app, notices, derived, dispatch, hydrated } = useAppStore();
  const [entry, setEntry] = useState<Entry | null>(null);
  const [tab, setTab] = useState<Tab>('chat');
  const [compareOpen, setCompareOpen] = useState(false);
  const model = useMemo(
    () => pictureModel(derived, app.goals, app.goalChanges),
    [derived, app.goals, app.goalChanges],
  );
  const comparison = useMemo(
    () => compareHome(derived.inputs, derived.engine, app.goals),
    [derived, app.goals],
  );

  // "What changed" (S9): diff the previous and current engine views once per change. Derived
  // during render from the previous value, so nothing is stored or replayed after a reload.
  const [seen, setSeen] = useState<{ model: PictureModel; findingIds: string[] } | null>(null);
  const [changes, setChanges] = useState<{ items: Change[]; findings: string[] }>({
    items: [],
    findings: [],
  });
  if (hydrated && seen?.model !== model) {
    if (seen) {
      // Figures appearing for the first time are not changes; only moved figures are. Findings
      // are compared by id, so a reworded figure is not announced as a new finding.
      const items = whatChanged(seen.model, model).filter((c) => c.from !== 'not shown');
      const added = seen.findingIds.length
        ? derived.findings
            .filter((f) => !seen.findingIds.includes(f.id))
            .map((f) => `New: ${findingText(f)}`)
        : [];
      if (items.length || added.length) setChanges({ items, findings: added });
    }
    setSeen({ model, findingIds: derived.findings.map((f) => f.id) });
  }
  const resumed =
    app.consent.fictionalOnly &&
    (app.ledger.length > 0 || app.goals.length > 0 || app.turns.length > 0);
  const inShell = entry !== null || resumed;

  /** Advisor intents only move the view or propose a plan; nothing is accepted for the person. */
  function applyIntents(intents: AdvisorTurn['intents']) {
    for (const intent of intents) {
      if (intent.type === 'show') setTab(intent.view === 'plan' ? 'plan' : 'picture');
      if (intent.type === 'compare') {
        setCompareOpen(true);
        setTab('plan');
      }
      if (intent.type === 'propose_actions' && comparison) {
        if (proposeScenario(comparison, intent.scenarioId, derived.findings, dispatch))
          setCompareOpen(false);
        setTab('plan');
      }
    }
  }

  function start(e: Entry) {
    if (e === 'demo') dispatch({ type: 'loadDemo' });
    setEntry(e);
    setTab(e === 'demo' ? 'picture' : 'chat');
  }

  return (
    <main className={styles.shell}>
      <header className={styles.top}>
        <Link href="/" className={styles.brand}>
          wealth advisor <span>/ fictional demo</span>
        </Link>
        <div className={styles.row}>
          <Link href="/privacy" className={styles.muted}>
            Demo data notice
          </Link>
          <button
            type="button"
            className={styles.button}
            data-testid={TEST_IDS.clearEverything}
            onClick={() => {
              dispatch({ type: 'clear' });
              setEntry(null);
              setTab('chat');
            }}
          >
            Clear everything
          </button>
        </div>
      </header>
      <p className={styles.banner}>
        Fictional data only · no accounts are connected and nothing moves money · progress you
        report is labeled “reported · not verified” · not professional advice.
      </p>
      {notices.length > 0 && (
        <div className={styles.notices} role="status">
          {notices.map((n, i) => (
            <p key={`${i}-${n}`} className={styles.notice}>
              <span>{n}</span>
              <button
                type="button"
                className={styles.link}
                onClick={() => dispatch({ type: 'dismissNotice', index: i })}
              >
                Dismiss
              </button>
            </p>
          ))}
        </div>
      )}
      {!hydrated ? null : !inShell ? (
        <Landing
          consent={app.consent.fictionalOnly}
          provider={app.consent.provider}
          onConsent={(fictionalOnly, provider) =>
            dispatch({ type: 'consent', fictionalOnly, provider })
          }
          onStart={start}
        />
      ) : (
        <>
          <div className={styles.tabs} role="tablist" aria-label="Advisor views">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                id={`tab-${t.id}`}
                aria-selected={tab === t.id}
                aria-controls={`pane-${t.id}`}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div className={styles.panes}>
            <section
              id="pane-chat"
              role="tabpanel"
              aria-labelledby="tab-chat"
              className={styles.pane}
              data-active={tab === 'chat'}
            >
              <h2 className={styles.paneTitle}>Chat</h2>
              {entry === 'numbers' ? (
                <QuickNumbersCard
                  onSave={(entries) => dispatch({ type: 'recordManual', entries })}
                />
              ) : (
                <details>
                  <summary>Enter quick numbers instead</summary>
                  <QuickNumbersCard
                    onSave={(entries) => dispatch({ type: 'recordManual', entries })}
                  />
                </details>
              )}
              <WhatChanged
                changes={changes.items}
                findings={changes.findings}
                onDismiss={() => setChanges({ items: [], findings: [] })}
              />
              <ChatPane
                app={app}
                opener={opener(model)}
                dispatch={dispatch}
                onIntents={applyIntents}
              />
            </section>
            <section
              id="pane-picture"
              role="tabpanel"
              aria-labelledby="tab-picture"
              className={styles.pane}
              data-active={tab === 'picture'}
            >
              <h2 className={styles.paneTitle}>Picture</h2>
              <PicturePane
                model={model}
                ledger={app.ledger}
                goals={app.goals}
                dispatch={dispatch}
              />
            </section>
            <section
              id="pane-plan"
              role="tabpanel"
              aria-labelledby="tab-plan"
              className={styles.pane}
              data-active={tab === 'plan'}
            >
              <h2 className={styles.paneTitle}>Plan</h2>
              <PlanPane
                app={app}
                derived={derived}
                model={model}
                comparison={comparison}
                open={compareOpen}
                onOpen={setCompareOpen}
                dispatch={dispatch}
              />
            </section>
          </div>
        </>
      )}
    </main>
  );
}
