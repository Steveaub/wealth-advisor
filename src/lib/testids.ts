/**
 * The data-testid contract between the UI track and the golden-journey Playwright spec (B9a).
 * Each id is used by one element; the walkthrough step that needs it is noted (spec §10).
 */
export const TEST_IDS = {
  // Step 1 · landing and consent
  startWithGoal: 'start-with-goal',
  landingInput: 'landing-input',
  startWithNumbers: 'start-with-numbers',
  loadDemoHousehold: 'load-demo-household',
  fictionalConsent: 'fictional-consent',
  openaiConsent: 'openai-consent',
  chatOpenaiConsent: 'chat-openai-consent',
  modeBadge: 'mode-badge',
  modeNotice: 'mode-notice',
  // Steps 2–6 · chat and review
  chatInput: 'chat-input',
  chatSend: 'chat-send',
  advisorBubble: 'advisor-bubble',
  reviewCard: 'review-card',
  confirmCard: 'confirm-card',
  confirmYes: 'confirm-yes',
  confirmNo: 'confirm-no',
  reviewConfirmAll: 'review-confirm-all',
  pendingChange: 'pending-change',
  /** A pending note that replaced an earlier unconfirmed note (P1b). */
  replacedNote: 'replaced-note',
  goalDetails: 'goal-details',
  // Steps 3–4 · Picture
  todaySpending: 'today-spending',
  todayRoom: 'today-room',
  todayUnassigned: 'today-unassigned',
  todayPreliminary: 'today-preliminary',
  safetyRunway: 'safety-runway',
  safetyTarget: 'safety-target',
  safetyGap: 'safety-gap',
  freedomFunded: 'freedom-funded',
  freedomBlocked: 'freedom-blocked',
  pictureWaiting: 'picture-waiting',
  howCalculated: 'how-calculated',
  howCalculatedPanel: 'how-calculated-panel',
  // Step 5 · goal verdict
  homeVerdict: 'home-verdict',
  // Step 7 · compare
  compareOpen: 'compare-open',
  scenarioCard: 'scenario-card',
  scenarioChoose: 'scenario-choose',
  reserveRecommendation: 'reserve-recommendation',
  reserveCustomInput: 'reserve-custom-input',
  reserveCustomSubmit: 'reserve-custom-submit',
  retirementSummary: 'retirement-summary',
  investCustomInput: 'invest-custom-input',
  investCustomSubmit: 'invest-custom-submit',
  freedomInvestments: 'freedom-investments',
  investConfirmFirst: 'invest-confirm-first',
  cutWindow: 'cut-window',
  sensitivityTable: 'sensitivity-table',
  // Steps 8–9 · plan and progress
  planAction: 'plan-action',
  scenarioUnavailable: 'scenario-unavailable',
  actionAccept: 'action-accept',
  actionStarted: 'action-started',
  actionReport: 'action-report',
  actionReportAmount: 'action-report-amount',
  actionStatus: 'action-status',
  provenanceBadge: 'provenance-badge',
  whatChanged: 'what-changed',
  // Steps 10–11 · persistence and numbers path
  clearEverything: 'clear-everything',
  // S3.3 · saving to the account
  saveStatus: 'save-status',
  saveAgain: 'save-again',
  keepSaved: 'keep-saved',
  reviewSaved: 'review-saved',
  checkSaved: 'check-saved',
  startFreshConfirm: 'start-fresh-confirm',
  startFreshAgain: 'start-fresh-again',
  quickNumbersField: 'quick-numbers-field',
  quickNumbersSave: 'quick-numbers-save',
} as const;
export type TestId = (typeof TEST_IDS)[keyof typeof TEST_IDS];
