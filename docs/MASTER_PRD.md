# Master Product Requirements Document — AI Wealth Advisor

**Version:** 0.2 | **Date:** 2026-10-16 | **Status:** Working product vision, not implementation or market validation.

## 1. Company objective and framing

Build a real consumer-finance company: useful product, trustworthy outcomes, retention, sustainable unit economics, and potential scale, fundraising, and eventually an exit. The November 2, 2026 YC deadline is an initial milestone. Product success must be viable independently of YC.

**Founder thesis:** Much of basic financial planning and diversified portfolio construction is standardized; conventional dashboards do not reliably change behavior. The opportunity is to make financial tradeoffs emotionally legible (especially as **time and financial freedom**), provide direct evidence-based guidance, and help people consistently **execute** appropriate plans with less friction and willpower. This is a hypothesis to test, not a claim that every planning problem is solved or that visual framing demonstrably changes behavior.

**Product promise (hypothesis):** Understand what your money makes possible, know what to do next, and get help following through.

**Positioning:** AI Wealth Advisor first; possible future expansion toward an AI Life Advisor that navigates benefits, career/education assistance, and other fragmented opportunities. Do not broaden the initial product into a universal assistant.

**API-first product strategy (founder-supported):** Wealth Advisor is the financial intelligence and workflow orchestration layer over users' **existing** banks and brokerages. Integrate qualified third-party providers for connectivity and future execution instead of rebuilding financial infrastructure. Our differentiation is trusted normalization of context, deterministic planning, personalized behavioral guidance, and follow-through—not merely possession of API connections. No brokerage account migration or new custody platform is required for the initial product. Choose specific vendors on verified coverage, cost, contractual terms, security, and reliability, rather than branding.

## 2. Intended users, jobs to be done, and unresolved segment

Founder initially identifies 'people who want financial planning' as prospective customers, without choosing a precise launch segment. This is too broad to target efficiently. Early customer discovery should compare a manageable segment such as working households with income, debt, and some savings/investments; user type is **not finalized**.

Jobs to be done:
- Understand my true current position without staring at generic charts.
- Translate a decision today into lifestyle, time, and financial-independence consequences.
- Know how much to hold in an emergency reserve, invest, or use to pay down high-interest debt.
- Build habits that work even when I do not open banking apps frequently.
- Navigate unexpected financial changes with timely and respectful support.

Target users may include stable-income earners, commission-based workers, dual-income households, people with dependents, and later people with complex finances. Accuracy and regulatory scope must be tailored to each use case.

## 3. Product principles (founder-supported)

1. **Time over disconnected balances.** Communicate wealth as a relationship between assets and the ability to support desired spending without ongoing labor. Conventional charts can remain supportive detail, not the primary proposition.
2. **Action, not just analysis.** Recommend concrete next steps, show options and tradeoffs, check follow-through.
3. **Direct and grounded.** Challenge harmful financial behaviors such as speculative trading or excessive gambling with evidence and empathy; avoid flattery, moralizing, or unsupported diagnoses.
4. **User agency.** Recommend a path while displaying alternatives. Honor declared preferences, permissions, and limits.
5. **Proactive with consent.** Do not depend on users regularly checking account dashboards; contact them about meaningful changes, with configurable timing/quiet hours.
6. **Conversational discovery.** Let users talk naturally and go on tangents. Extract relevant facts selectively, ask concrete follow-ups, and preserve sources/uncertainty.
7. **Automate what is safe and authorized.** No overdraft, no unapproved movement of emergency savings into investments, no transfers beyond limits.
8. **Trust first.** User control, financial calculation correctness, privacy, security and regulatory boundaries are product features.
9. **Integrate existing infrastructure.** Use existing authorized financial, brokerage and AI APIs; own the data interpretation, workflow logic, financial models, and customer experience. Give users control of connections and data.

## 4. Core concept: financial freedom expressed through time

**Primary metric:** For a defined spending goal and a chosen modeled portfolio withdrawal rate, report the number of months of the **user's annual desired lifestyle** that the portfolio could theoretically support per year. Target = 12 funded months per year. Example: at $100,000 annual spending and 4% modeled withdrawal, $2.5 million corresponds to 12 months/year; approximately $416,667 corresponds to 2 months/year. Clearly label this as a *model-based estimate* and never promise indefinite portfolio survival. See FINANCIAL_RULES.md.

**Separate metric:** Emergency cash runway measures how long liquid emergency reserves cover a reduced emergency budget if income stops. Do not confuse this one-time runway with recurring portfolio-funded lifestyle capacity.

Show at least three perspectives: (a) current lifestyle, (b) desired future lifestyle, (c) projected future lifestyle including potential inflation and behavioral lifestyle creep. Allow users to switch frames and see definitions, assumptions, uncertainty and taxes.

## 5. Key experiences and epics

### 5.1 Conversational discovery and profile
- Open-ended text-first conversation; voice a future option, not required for the first build.
- Ask adaptive concrete behavioral questions ('What changed after your last raise—dining out, travel, recurring subscriptions?') rather than requiring exact self-reported dollar changes.
- Collect: household size and dependents; employment/income pattern; essential expenses; discretionary categories; debt; cash and investments; goals; risk/comfort; investment horizon; upcoming major expenses; preferences and consent.
- Route messages: only preprocess when they contain meaningful new facts, corrections, behavior indicators, or goal changes. Routine chat need not trigger heavy extraction.
- Preserve raw user messages privately, extracted structured claims, source attribution (user self-report / imported transaction / computed estimate), timestamps, confidence, and corrections. A hypothesis is not verified behavior.
- Provide selective brief insights during discovery when clearly useful; save deeper financial interpretation for a structured report. Avoid irrelevant interruptions.
- Users can review, correct, export and delete saved personal context.

### 5.2 Time-based dashboard and planning
- Hero metric: funded months of annual lifestyle per year, clearly not cash emergency runway.
- Show annual target spending, assumed rate, eligible investment assets, associated target portfolio, and gap.
- Give 'what if' comparisons for contribution changes, desired lifestyle, retirement timing, and changes in spending.
- Provide actionable prioritized recommendation plus alternatives, assumptions, uncertainty, and user-friendly explanation.

### 5.3 Three-tier financial pyramid and cash-flow waterfall
- **Top: Operating** — checking, credit-card bills, predictable flows, preventing expensive revolving debt.
- **Middle: Stability** — liquid emergency funds; target based on reduced emergency budget and household risk, roughly 3–12 months depending on stability and obligations.
- **Base: Long-term investment** — diversified investing after safeguards; recurring contributions and periodic rebalancing are the longer-term ambition.
- The user can allocate a paycheck across accounts via payroll split direct deposits if employer/payroll supports it; otherwise post-payday transfers only after settlement checks and consent.
- Once the reserve target is funded, new discretionary savings may be redirected to investments. If depleted, show options: pause investing, reduce it, or split contributions; model time to replenish and upcoming needs. **Do not impose one rigid rule.**
- Personalized recommendations account for commission/variable pay, stable/dual income, dependents, job risk, major planned expenses, and preferences. Income patterns must be learned rather than flagged blindly on a single low paycheck.

### 5.4 Behavioral learning and intervention
- Detect potential post-raise/bonus/windfall spending changes; home sales and inheritance are event types to eventually support.
- Combine user narratives and permissioned financial transactions. Where history is missing, ask pointed self-report questions. Never equate self-report with measured spending.
- Estimate tradeoffs between 'spend more now' and progress toward financial freedom with explicitly model-based projections.
- Learn what motivates users—reassurance, time gained, impact of inaction—while preserving agency and avoiding coercive framing.
- Provide direct, respectful explanations when observed behavior conflicts with stated goals. Personalize alert thresholds, relevance, cadence, and channels. Positive reinforcement matters too.

### 5.5 Proactive monitoring
- With user consent, periodically check for meaningful changes: recurring spending drift, declines in income, missed paychecks, lower emergency reserves, approaching goals, unusual windfalls, and overdue financial tasks.
- For first ambiguous signals, ask; for repeated or combined signals, escalate according to previously granted permissions.
- Avoid alert fatigue; show evidence and uncertainty ('We noticed a lower deposit; is this expected?').

### 5.6 Financial Autopilot (future execution)
- User selects **Autopilot** or **Monthly Approval**. Both allow notifications and proposals; only authorized Autopilot actions execute within approved policies.
- Autopilot may reallocate future contributions after sustained material changes, not react blindly to one data point.
- Hard boundaries: never initiate overdraft; never drain emergency savings to invest except when user explicitly changes target and separately authorizes disposal of excess; never move more than amount, frequency or destination permissions; ask for approval for strategy changes outside policy.
- Observe transactional state, pending payments, holdings, fees, tax/account constraints, market/settlement and idempotency rules. Maintain auditable action and reversal/escalation records.
- Regulatory/partner architecture and legal review required before implementing live transfers or investment trades.

### 5.7 Emergency Mode (later stage)
- When income stops or a major shock occurs, users are likely overwhelmed. Present a simplified crisis budget, liquid runway, bills to prioritize, changes to contributions, and sequential recovery tasks.
- Emergency budget: full essential costs plus roughly 50% or less of dining/entertainment, remove discretionary travel, but preserve affordable enjoyment. Actual amounts are configurable and contextual; this is a founder-preferred starting policy, not a universally safe formula.
- First missing paycheck prompts check-in. A recurring signal or multiple indicators (e.g., missed bills + reserve withdrawals) may escalate after consent/configuration.
- Find applicable unemployment benefits, creditor hardship arrangements, insurance claims, food/utility assistance and payment relief. Distinguish negotiating approved relief from unilaterally skipping payments.
- Long-term vision: authorized AI agent researches, contacts providers, negotiates, tracks outcomes and seeks approval before accepting terms or making commitments. Provider acceptance, authentication and legal constraints are not solved.

### 5.8 Future AI Life Advisor
- Explore broader discovery and navigation of fragmented resources: public-library adult education, career programs (e.g., Job Corps where eligibility applies), benefits, training, etc.
- Keep outside initial YC MVP; evaluate as an extension of Emergency Mode or a separate product later.

### 5.9 Unified financial context through read-only APIs (early integration priority)
- Users should retain existing checking, savings, credit, loan and brokerage accounts. Connecting data through appropriately authorized APIs is preferable to requiring account transfers or recreating financial rails.
- Evaluate **Plaid** as an initial banking/transaction/eligible investment-coverage candidate and **SnapTrade** as an initial brokerage/holdings candidate. These are *candidates*, not an irreversible vendor choice or a claim that every institution and data field is supported. Confirm institution coverage, licensing/terms, scopes, availability, sync semantics, pricing, and developer access.
- Build a **small read-only provider adapter**: connection authorization; provider-specific account and holding IDs; normalized financial account, holding, transaction and balance records; sync timestamps; connection status and failures; source metadata; consent and revocation. Keep raw provider responses inaccessible to the LLM by default.
- Preserve accuracy: do not double-count overlapping accounts imported from multiple services; distinguish portfolio market value, cash held in brokerage, liabilities, emergency reserve, inaccessible/restricted assets, and stale, pending, missing or estimated data. Ask users to resolve ambiguous account classifications.
- Use fictional data and provider sandboxes to develop in parallel with the financial calculator/UI work. Target **limited real read-only connections before November 2 only if** account-level isolation, security review, explicit granular consent, provider approval, privacy disclosures and failure handling pass. Maintain manual/demo entry as a functional fallback.
- Real account access does not authorize trades, transfers, direct payroll changes or disclosure of raw transactions to an AI provider. Treat those as separate regulated and consented future capabilities.
- Prioritize integrations that measurably improve the user's ability to understand finances and take action; do not build a sprawling provider catalogue for its own sake.

## 6. MVP and non-goals

See MVP_SPEC.md for a dedicated October 16–November 2 vertical-slice specification. MVP candidate: responsive web experience, fictional/manual finance profiles, deterministic freedom metric and emergency-fund calculator, financial pyramid, simple what-if, conversational context with transparent provenance, prioritized action plan, and testable local or scheduled-demo alert simulation.

**Not MVP:** Live transaction movement, investment trading, unrestricted production-scale account aggregation, actual autonomous hardship negotiation, complex tax advice, fully autonomous agent fleets, native apps, or third-party ingestion without security/legal review. **Read-only banking and brokerage sandbox integrations are an early parallel MVP development track**, with a conditional opt-in real-account pilot if gates are met; neither should block the deterministic fictional/manual-data experience. Any stretch scope must not displace a functioning core workflow and user testing.

## 7. Business model and go-to-market hypotheses

YC's 2025 'AI for Personal Finance' request described *near-zero cost to deliver personalized advice*, not a requirement that consumer price be exactly $0. Founder wants affordability without a settled pricing model.

Initial candidate model to validate: free useful financial-freedom snapshot and plan; paid personalized monitoring, coaching and eventually automation. Price testing must account for connectivity fees and refresh frequency per active linked account. Indicative price hypotheses (not research-validated): $10–15/month for coaching; higher tier for authorized automations. Economics must include account aggregation, inference, secure hosting, customer support, disputes, compliance, payment processing and retention. Avoid referral commissions that undermine unbiased advice without carefully reviewing incentives.

Candidate initial customer discovery: 5–10 interviews/demos from a selected working-adult segment; record problem severity, spontaneous 'aha', action completion, willingness to pay, repeated usage, and demand for permissioned outreach. Avoid declaring product-market fit on enthusiastic demos alone.

## 8. Success measures (proposals, not baseline results)

- Activation: % of new users completing profile and seeing a verified freedom metric.
- Comprehension: % who can correctly explain 'funded months' versus emergency runway.
- Behavioral effect: % who select a recommended action, complete it, and sustain it at 30/60/90 days.
- Engagement: useful returning interactions, notification relevance and opt-outs; never maximize time-in-app alone.
- Trust: factual corrections, calculation test pass rate, adverse/unsafe guidance incidents, deletion requests fulfilled.
- Economics: infrastructure plus AI cost per active user, paid conversion, retention, support cost, contribution margin.

## 9. Compliance and trust constraints

- Information about investments, retirement, taxes, debt and insurance can cross legal/regulatory boundaries. Obtain appropriate legal guidance on investment-adviser status, personalized advice, SEC/state requirements, custody/money transmission and automation before relevant production functionality. User consent does not substitute for regulatory authority.
- Do not promise a '4% rule' guarantees indefinite safety in all market scenarios; rates are modeled assumptions and need sensitivity analysis.
- Never use an LLM as the authoritative arithmetic or money-movement engine; rely on typed deterministic calculations with tests, auditable inputs and clearly disclosed assumptions.
- Security: least privilege, encrypted transit/storage, per-user access control and row-level security (if Supabase chosen), secrets management, safe logging, provider credential isolation, backups, incident handling, deletion/export, data-minimization and consent/audit log.
- Protect against prompt injection in retrieved financial and provider data. External content is not trusted instruction.
- For preview testers, prefer fictional data until privacy, account-access and product/legal terms are ready.

## 10. Key open questions to resolve via prototypes/users

- Which providers actually cover our earliest users' banks, credit unions, retirement plans and brokerages? How often does each update and which account types/holdings/transactions are reliably available?
- What do sandbox access, real-account eligibility, minimum fees, rate limits, data retention and developer agreements permit by the YC milestone?
- Which personal data must remain entirely within our backend, and what sanitized facts may be passed to AI for explanations with affirmative user consent?
- Can we demonstrate accurate deduplication, connection revocation and financial profile reconciliation before inviting real accounts?

1. Which first customer segment has highest pain and willingness to adopt/pay?
2. Does time-based wealth framing produce better understanding **and real follow-through** than a normal net-worth dashboard?
3. How should 'eligible portfolio assets' treat taxes, retirement-account restrictions, rental income, housing equity, and liabilities?
4. What payout horizon, real-vs-nominal spending, inflation and rate sensitivity must the freedom metric expose?
5. How will user permission, notifications, retention, account connections and interventions be governed?
6. When should extraction/context consolidation run; what gets remembered or requires confirmation?
7. Does the product provide general education, personalized investment advice, or work through a regulated partner? Seek counsel before release.
8. Which first user action is genuinely indispensable, beyond attractive visualization?
9. Pricing and per-user unit economics after observing real demand and costs.
10. Final company/product name, brand and positioning.

## 11. Development governance

- Source of truth: PRD, decision log, financial rules, architecture, source code, test evidence and GitHub Issues/PRs.
- Claude Code/Codex can propose and implement, but claims of 'done' require code/test evidence; the founder approves priority, UX, risky actions and release.
- Each completed feature updates relevant docs and acceptance tests.
- Make clear whether claims are: founder preference, design proposal, verified measurement, or deployed behavior.
