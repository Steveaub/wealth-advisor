'use client';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { activeComparison, hasReadyOption } from '@/lib/state/compare';
import { letterId } from '@/lib/state/reducer';
import { useAppStore } from '@/lib/state/use-app-store';
import { TEST_IDS } from '@/lib/testids';
import styles from './advisor.module.css';
import { ChatPane } from './chat-pane';
import { ConfirmCard, type Draft } from './confirm-card';
import { Landing, type Entry } from './landing';
import { PicturePane } from './picture-pane';
import { opener, pictureModel, type PictureModel } from './picture-model';
import { findingText, findingsNeedPlan, whatChanged } from './plan-model';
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
  const [firstMessage, setFirstMessage] = useState<string | undefined>();
  const [tab, setTab] = useState<Tab>('chat');
  const [compareOpen, setCompareOpen] = useState(false);
  // Set when the advisor sends the person to the plan, even if nothing could be proposed yet.
  const [planAsked, setPlanAsked] = useState(false);
  const model = useMemo(
    () => pictureModel(derived, app.goals, app.goalChanges),
    [derived, app.goals, app.goalChanges],
  );
  // A monthly amount the person typed for the current options; chosen ones are kept with the plan.
  const [customAmount, setCustomAmount] = useState<number | null>(null);
  // A step the advisor asked the person to accept, or a contribution they described: a card
  // in the chat that changes nothing until they click.
  const [draft, setDraft] = useState<Draft | null>(null);
  // One comparison applies (home, else retirement, else emergency savings), chosen exactly as the
  // server-side advisor context chooses it.
  const comparison = useMemo(
    () => activeComparison(app, derived, customAmount),
    [derived, app, customAmount],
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
  // Progressive disclosure: the conversation leads, and each view appears once it has something
  // to show. Nothing is removed: every view is the same component it always was. Plan stays
  // reachable whenever a finding lives there, so a warning never depends on a dismissible notice.
  const visible: Tab[] = [
    'chat',
    ...(app.ledger.length > 0 || app.goals.length > 0 ? (['picture'] as const) : []),
    ...(planAsked ||
    compareOpen ||
    app.actions.length > 0 ||
    findingsNeedPlan(derived.findings) ||
    hasReadyOption(comparison)
      ? (['plan'] as const)
      : []),
  ];
  const active: Tab = visible.includes(tab) ? tab : 'chat';

  /** An option's label in the active comparison, or null when it is not there. */
  function optionLabel(id: string): string | null {
    if (!comparison) return null;
    const scenarios =
      comparison.kind === 'retirement'
        ? comparison.scenarios
        : comparison.rows.map((r) => r.scenario);
    return scenarios.find((s) => s.id === id)?.label ?? null;
  }

  function showPlan() {
    setPlanAsked(true);
    setTab('plan');
  }

  /** Advisor intents only move the view or propose a plan; nothing is accepted for the person. */
  function applyIntents(intents: AdvisorTurn['intents']) {
    for (const intent of intents) {
      if (intent.type === 'show') {
        if (intent.view === 'plan') showPlan();
        else setTab('picture');
      }
      if (intent.type === 'compare') {
        setCompareOpen(true);
        showPlan();
      }
      // An explicit request reveals Plan even when the proposal cannot be built yet, so its
      // missing-input guidance is shown instead of leaving the person on Chat.
      if (intent.type === 'propose_actions') {
        // Choosing replaces the plan, so with accepted steps the person is asked first, on a
        // card in the chat (the view stays on Chat so the card is seen, on a phone too).
        const label = optionLabel(intent.scenarioId);
        if (app.actions.some((a) => a.decision === 'accepted') && label) {
          setDraft({ kind: 'replace', optionId: intent.scenarioId, label });
          setTab('chat');
          continue;
        }
        if (
          comparison &&
          proposeScenario(comparison, intent.scenarioId, derived.findings, dispatch)
        )
          setCompareOpen(false);
        showPlan();
      }
      // A monthly amount the person named: shown as an option, exactly as if typed in Plan.
      if (intent.type === 'try_amount') {
        setCustomAmount(intent.monthlyCents);
        setCompareOpen(true);
        showPlan();
      }
      if (intent.type === 'draft_accept') setDraft({ kind: 'accept', stepId: intent.stepId });
      if (intent.type === 'draft_report')
        setDraft({
          kind: 'report',
          stepId: intent.stepId,
          amountCents: intent.amountCents,
          // Fixed now, so repeated clicks on this card can never count twice.
          operationId: letterId('report'),
        });
    }
  }

  function start(e: Entry, message?: string) {
    if (e === 'demo') dispatch({ type: 'loadDemo' });
    setFirstMessage(message);
    setEntry(e);
    setTab(e === 'demo' ? 'picture' : 'chat');
  }

  return (
    <main className={styles.shell}>
      <header className={styles.top}>
        <Link href="/" className={styles.brand}>
          <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M20 4C10 4 4 9 4 16c0 1.4.3 2.7.8 4C7 13 11 9.5 16 8c-4 2.5-7 6-8.6 11.4C8.6 19.8 9.8 20 11 20c6 0 9-6 9-16Z"
              fill="#1f5a43"
            />
          </svg>
          Wealth Advisor <span className={styles.pill}>Fictional demo</span>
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
              setPlanAsked(false);
              setCompareOpen(false);
              setCustomAmount(null);
              setDraft(null);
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
          {visible.length > 1 && (
            <div className={styles.tabs} role="tablist" aria-label="Advisor views">
              {TABS.filter((t) => visible.includes(t.id)).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  id={`tab-${t.id}`}
                  aria-selected={active === t.id}
                  aria-controls={`pane-${t.id}`}
                  onClick={() => setTab(t.id)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          )}
          <div className={styles.panes} data-count={visible.length}>
            <section
              id="pane-chat"
              role={visible.length > 1 ? 'tabpanel' : undefined}
              aria-labelledby={visible.length > 1 ? 'tab-chat' : undefined}
              className={styles.pane}
              data-active={active === 'chat'}
            >
              <h2 className={styles.paneTitle}>Chat</h2>
              {entry === 'numbers' && (
                <QuickNumbersCard
                  onSave={(entries) => dispatch({ type: 'recordManual', entries })}
                />
              )}
              <WhatChanged
                changes={changes.items}
                findings={changes.findings}
                onDismiss={() => setChanges({ items: [], findings: [] })}
              />
              <ChatPane
                app={app}
                opener={opener(model)}
                firstMessage={firstMessage}
                customAmount={customAmount}
                confirm={
                  draft && (
                    <ConfirmCard
                      key={
                        draft.kind === 'report'
                          ? draft.operationId
                          : draft.kind === 'replace'
                            ? `replace:${draft.optionId}`
                            : draft.stepId
                      }
                      draft={draft}
                      app={app}
                      dispatch={dispatch}
                      onChoose={(optionId) =>
                        !!comparison &&
                        proposeScenario(comparison, optionId, derived.findings, dispatch)
                      }
                      onDone={() => setDraft(null)}
                    />
                  )
                }
                dispatch={dispatch}
                onIntents={applyIntents}
              />
              {entry !== 'numbers' && (
                <details>
                  <summary>Enter quick numbers instead</summary>
                  <QuickNumbersCard
                    onSave={(entries) => dispatch({ type: 'recordManual', entries })}
                  />
                </details>
              )}
            </section>
            {visible.includes('picture') && (
              <section
                id="pane-picture"
                role="tabpanel"
                aria-labelledby="tab-picture"
                className={styles.pane}
                data-active={active === 'picture'}
              >
                <h2 className={styles.paneTitle}>Picture</h2>
                <PicturePane
                  model={model}
                  ledger={app.ledger}
                  goals={app.goals}
                  dispatch={dispatch}
                />
              </section>
            )}
            {visible.includes('plan') && (
              <section
                id="pane-plan"
                role="tabpanel"
                aria-labelledby="tab-plan"
                className={styles.pane}
                data-active={active === 'plan'}
              >
                <h2 className={styles.paneTitle}>Plan</h2>
                <PlanPane
                  app={app}
                  derived={derived}
                  model={model}
                  comparison={comparison}
                  open={compareOpen}
                  onOpen={setCompareOpen}
                  onCustomAmount={setCustomAmount}
                  dispatch={dispatch}
                />
              </section>
            )}
          </div>
        </>
      )}
    </main>
  );
}
