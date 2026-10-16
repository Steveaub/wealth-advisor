# November 2, 2026 MVP Specification — AI Wealth Advisor

**Status:** Proposed engineering scope, awaiting founder review. **Goal:** A reliable, demonstrable vertical slice and honest YC story, not an automated broker/adviser.

## 1. User promise and demonstrable outcome

A user enters a realistic financial situation, has a conversational discovery, and receives a personalized, time-based financial freedom assessment plus an actionable plan. They can modify spending/saving assumptions and see the deterministic numbers change, understand the effect of a reserve shortfall, and select a follow-up action.

**Primary demonstration:** A fictional user says: 'I earn commission, received a raise, started dining out more, and want to retire without working.' The product collects clarifying inputs; clearly separates annual *investment-funded lifestyle months* from emergency cash runway; identifies income variability and possible lifestyle creep; shows options for surplus allocation; and proposes one manageable next action.

## 2. MVP requirements and acceptance criteria

### MVP-01 — Running application
- Mobile-responsive Next.js + TypeScript app (proposed), accessible with shareable demo URL; no credentials required to try a seeded fictional demo mode.
- Clear navigation: Discover, Your Freedom, Your Pyramid, Your Plan.
- Build, lint, typecheck and tests run in CI; no exposed keys or PII.

**Accept:** Fresh install builds; live demo route opens on mobile and desktop; no fatal errors for realistic fictional profiles.

### MVP-02 — Fictional or manual financial profile
- User can select a seeded persona or enter annual income, essential bills, discretionary expenses, household constraints, liquid reserve, eligible investments, debt, annual goal spending and income pattern.
- Every field shows meaning/units; support corrections and missing-data prompts.
- Persist session locally only or in a minimal permission-scoped database as needed. No real credentials/account aggregation required for demo.

**Accept:** Editing any relevant field updates model results and alerts, with source label 'user-entered' or 'fictional demo'.

### MVP-03 — Financial Freedom in Time
- Calculate annual portfolio-funded spending, target portfolio, progress in funded months/year, and gap.
- Show example target $100,000/year at assumed 4% with $2.5m for 12 months; let user change assumptions.
- Explain '2 funded months each year' versus '2 months of emergency cash' in plain language.
- Show 4% as illustrative, not guaranteed in all markets, and distinguish illiquid or restricted assets.

**Accept:** Golden numerical tests in FINANCIAL_RULES.md pass; screen includes assumptions and risk notice; different $ values produce correct and readable outputs.

### MVP-04 — Emergency Budget and Pyramid
- Profile operating / emergency cash / investments in an intuitive 3-level visualization.
- Emergency budget = essentials + required commitments + configurable reduced dining/entertainment, excluding truly discretionary travel; adjust months target using income stability and household info.
- Surface reserve target, shortfall, runway and basic replenishment options from monthly surplus.

**Accept:** Tests for mixed expenses, zero denominators, commission-income caveat, and surplus-zero handling; reserve never included in freedom-investment numerator.

### MVP-05 — Conversational Discovery (bounded)
- Users can type messages in a conversation and answer a small set of contextual follow-up questions.
- AI can extract relevant observations into a profile proposal with a provenance label, but must not silently overwrite user-entered amounts or claim unverified spending trends as facts.
- If model/API unavailable, seeded scripted conversation can preserve demo flow with deterministic results. Document any fallback visibly.

**Accept:** Test conversation after promotion notes *self-reported increase in dining out*, not an invented amount; proposed profile changes can be reviewed/corrected.

### MVP-06 — Scenarios and Action Plan
- Compare at least two scenarios: additional monthly investing versus increasing emergency-fund contributions, or present versus desired annual lifestyle.
- Prioritized recommendation based on financial constraints and transparent rules, with at least one viable alternative. The user can select an action, not execute a bank transfer.
- 'Next month check-in' or simulated notification shows how proactive coaching would operate. Do not claim live monitoring unless genuinely implemented.

**Accept:** Changing contribution split changes expected refill time; all projections labeled assumptions; selected action is saved and visibly tracked in the demo.

### MVP-07 — Feedback and evaluation
- Seed 2–3 fictional persona profiles: stable-salary + debt, commission earner + savings, invested earner + lifestyle creep.
- Simple demo feedback intake (or interviews recorded separately) and analytics for journey completion without logging private financial details.
- Schedule 5–10 user conversations if feasible; record what they understood and whether they took a relevant action.

**Accept:** At least one reproducible end-to-end acceptance script covering profile → freedom metric → pyramid → options → action.

## 3. Prioritization

**P0 (must ship):** Working app and demo deployment; fictional/manual profile; correctly tested freedom metric; emergency reserve and pyramid; basic action-plan comparison; usable mobile design; visible disclaimers and reliability.

**P1 (high-value next):** Conversational onboarding with selective fact extraction; behavioral insight examples; richer scenarios; persistent action tracking; user-testing pipeline.

**P2 (stretch if verified capacity):** Scheduled demo notifications; typed contextual chat based on current app section; simple user accounts; source-labeled profile memory. Stretch only if P0 is stable.

**Out of scope by November 2:** Live financial-account connections, real-time bank surveillance, automated transfers/trades/rebalancing, hardship calls and negotiations, individualized tax optimization, complex household sharing, full advisor credentialing, live regulated investment recommendations, native iOS/Android.

## 4. Illustrative sprint (replan daily)

- **Oct 16–18:** Create private repo, docs, scaffold, CI, first working calculation route; test and demo deployment.
- **Oct 19–22:** Financial Freedom view, financial rules, input validation, fictional personas.
- **Oct 23–25:** Emergency/pyramid and options simulations; interactive full user journey.
- **Oct 26–28:** Conversation and behavioral context if safe; actual interviews, evidence capture, defects.
- **Oct 29–31:** Demo polish, usability, failure cases, YC founder video/application.
- **Nov 1:** Submit YC early, with Nov 2 buffer; continue company-building afterward.

These are targets, not promises of completed work. Use PRs for parallel tasks with clean file ownership and shared contracts.

## 5. YC demonstration acceptance script

1. Open a public demo showing fictional-data notice.
2. Select variable-income demo user; enter $100k desired annual lifestyle and $416,667 eligible invested assets.
3. Verify freedom meter displays approximately 2 **funded months of lifestyle per year** at 4% assumption.
4. Verify emergency runway separately calculates from emergency cash and reduced budget.
5. Change annual spending and see funded months update.
6. Choose a reserve-replenishment scenario; observe monthly contribution tradeoff and time to refill.
7. Review an evidence-labeled behavioral observation (from self-report) and select a recommended action.
8. Show the next action and brief feedback/testimonials only when genuine.

## 6. Release gates

- Every published numeric example verified in tests.
- No personalized financial history exposed by URLs, logs or public demo.
- No real-money buttons masquerading as working transfers.
- Screen-reader-readable labels and keyboard navigation for critical actions.
- Privacy/terms/disclosure requirements reviewed before soliciting real sensitive data.
