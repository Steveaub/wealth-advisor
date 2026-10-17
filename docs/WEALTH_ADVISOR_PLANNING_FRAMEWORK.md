# Wealth Advisor Planning Framework — Professional Foundations, AI-Native Execution

**Status:** Proposed product/workflow specification for founder review; not implemented or validated with users.  
**Date:** 2026-10-16  
**Scope:** Planning behavior, information flow, recommendation boundaries and follow-through. Not a production UX design or regulatory compliance determination.

## 1. Product philosophy and decision boundary

**Founder direction:** Established financial planning practice is a **source of ideas and quality checks—not a constitution, certification claim, or prescribed user journey**. Use CFP Board material and leading wealth-management practices to understand what a sound assessment considers. Wealth Advisor owns the actual workflow and must challenge conventions through customer evidence.

**Founder direction:** Conversation is primary; the financial picture and complete plan support the conversation. The user can interrupt, ask questions, correct facts, change goals or explore a scenario at any time. Useful observations can appear during discovery; the comprehensive plan is presented in a guided walkthrough and remains accessible afterward. The long-term differentiation is helping users follow through, ultimately with safe, authorized automation.

**Product hypothesis to test:** A continuous, conversational and progressively automated workflow can increase user comprehension, appropriate action completion and sustained progress relative to conventional planning experiences. This is **not yet demonstrated** by our product or established by citing research about automatic enrollment in other contexts.

### What we borrow, adapt and reject

| Established practice / reference | Proposed Wealth Advisor treatment |
| --- | --- |
| Explore qualitative and quantitative client circumstances | Retain; learn organically and capture only information relevant to the user's requested scope. |
| Establish and prioritize goals | Retain; users can mention goals immediately, but amounts, priorities and trade-offs are refined as context arrives. |
| Assess current and alternative courses | Retain; compare realistic paths using deterministic, versioned calculations. |
| Develop and explain recommendations | Retain; recommend a grounded path, disclose assumptions and allow alternatives. |
| Implementation and monitoring | Make follow-through central, including tracking, check-ins and eventual authorized execution. |
| Seven prescribed client-facing stages or long static intake forms | **Do not adopt.** Internal planning tasks may overlap, repeat or be resumed. |
| Automatically equate an early observation with personalized investment advice | **Do not adopt.** Use narrow calculation/readiness checks and legal boundaries. |

CFP Board's seven-step process is one professional reference, **not Wealth Advisor's product architecture**. CFP Board requirements concern CFP professionals when applicable; they do not independently authorize Wealth Advisor's services. Actual US regulatory, privacy, investment-advice, payments and consumer-protection duties require separate analysis and qualified review before release.

## 2. AI-native conversation, not a questionnaire

A natural interaction can touch multiple planning topics in a single exchange; the system maintains internal *work to complete* rather than a rigid sequence of screens.

1. **Open with what matters.** Ask what brought the person here and what they want money to enable; listen before requesting accounts or lengthy personal details.
2. **Build context in conversation.** Explore household, income, spending, assets, liabilities, life events and concerns as relevant. Answer diversions, then return to outstanding important questions.
3. **Offer account connections when useful.** Explain what a read-only connection would help clarify; allow manual entry and decline/revisit. Plaid/SnapTrade are *candidates*, not a guarantee of coverage or enabled connections.
4. **Shape goals as information arrives.** Home, education, vehicle, travel, retirement, other purchases, debts and custom aspirations can coexist. Distinguish aspiration from a confirmed, budgeted goal.
5. **Assess risks and trade-offs.** Consider liquidity, high-cost debt, income variability, household obligations, tolerance for volatility, capacity to absorb loss and **goal-specific** horizons.
6. **Share small, appropriate observations.** If inputs are sufficient, explain a narrow fact or hypothetical comparison in everyday English, labeled as preliminary where appropriate.
7. **Deliver the integrated plan.** When enough relevant facts have been confirmed, present a guided walkthrough; allow full-plan inspection, corrections and scenario changes at any time.
8. **Help implement and revisit.** Translate selected actions into tracked follow-through. Monitor only with permission and adequate evidence. Eventually support explicitly approved transfers/actions through appropriately regulated and secured providers.

These eight behaviors are **not fixed sequence gates**. The advisor may revisit any of them, and account connections or goal discussions may occur at different times. Do not make completion of irrelevant intake fields a prerequisite for useful limited insights.

## 3. Structured profile behind the conversation

For the first slice, reuse existing profile and claim concepts in `docs/CONVERSATION.md` and `docs/ARCHITECTURE.md`; do not create a new storage platform or orchestration framework just to represent stages.

**Candidate minimum data contract (proposed, adapt to existing types):**

- `ProfileFact`: concept/field, typed value and units, origin (`user_report`, `provider_import`, `derived`, `illustrative_assumption`), source timestamp, review status (`proposed`, `confirmed`, `disputed`, `stale`), updated time and replacement/supersession reference. Imported observations are not inherently complete or correctly categorized.
- `Goal`: user wording, goal type or custom type, target amount or monthly lifestyle need, existing earmarked resources, timing/horizon, priority, assumptions and confirmation status. Keep earmarked funds separate from reserves and eligible investments.
- `PlanningContext`: known facts, gaps, competing/conflicting claims, active user question, eligible narrow insights, outstanding checks, permitted tools/consents, and a lightweight pointer to where discussion can resume.
- `PlanScenario`: dated, versioned inputs and assumptions, deterministic calculation results, alternatives, observed constraints, preview vs approved state and limitations.
- `Action`: what the user chose, expected outcome, due date/frequency, status, evidence of completion or failure and any required separate authorization. A proposal is never an executed transfer.

Never silently promote an inferred or self-reported value to a provider-confirmed one. Confirmation of a user's report means **the user accepted it**, not that the figure has been externally verified. Facts and calculations should retain enough source history to show *why* a number appears and permit correction.

Use data minimization: do not ask for SSNs, credentials, raw bank identifiers or detailed sensitive history for fictional planning. No real financial profile persistence, live provider reads or raw sensitive data to an LLM before security/privacy/legal gates in `docs/RELEASE_GATES.md` pass.

## 4. Collection priorities and relevance

Ask what matters for the current question, not every field for every person.

| Context area | Typical information and why it matters |
| --- | --- |
| Personal and household | Dependents, shared finances, employment changes, material obligations and stated values. |
| Income and cash flow | Take-home income, pay schedule, variability, necessary bills, flexible spending, upcoming payments and actual surplus. |
| Financial inventory | Checking/savings, **designated** emergency reserve, other earmarked savings, debt balances/rates/minimums, investment assets and access restrictions. |
| Goals | Purpose, desired timing, monthly or total cost, existing resources, importance and trade-offs. Retirement begins with desired **monthly** lifestyle spending, not a demand for a total portfolio number. |
| Risk and constraints | Income stability, reserve needs, liquidity horizon, emotional comfort with volatility, ability to absorb losses, taxes, insurance, account eligibility and legal considerations where relevant. |
| Follow-through | Current contributions, blockers (understanding, disagreement, affordability, logistical friction or habit), preferred approvals and reminders. |

The system should display *unknown*, *estimated*, *reported*, *stale* and *confirmed* without burying these distinctions in footnotes. It must reconcile duplicates and avoid double-counting if user reporting and later read-only imports overlap.

## 5. Financial judgment and recommendation readiness

**Proposed design principle:** Match the depth of advice to the quality of relevant information.

- **Early, limited insight:** With confirmed/reviewed cash and a well-defined emergency budget, show cash runway as a calculation; note exclusions and missing obligations.
- **Hypothetical trade-off:** With a credible disposable cash-flow estimate, compare reserve contributions versus earmarked goals versus eligible investment savings. Treat this as a scenario, not an instruction to transfer.
- **Full integrated plan:** Requires review of the *material* household, cash-flow, debts, goals, liquidity and risk/constraints information relevant to the plan's scope. Surface material unknowns and reconcile contradictions before finalizing.
- **Individualized investment guidance or live action:** Beyond this fictional-data MVP and blocked pending scoped legal/regulatory/provider review, suitability/fiduciary analysis where applicable, explicit permissions and security tests. A complete-looking chatbot profile does **not** grant authority to provide regulated advice or move funds.

Use the existing deterministic finance engine as numerical authority. Keep portfolio-funded months **per year** separate from one-time emergency reserve runway, and never equate an illustrative withdrawal-rate assumption with a guarantee. Never promise projections or automatic investment returns not actually modeled.

**Illustrative safe behavior:** If someone says, “I want to retire, but I don't know how much I need,” ask what monthly lifestyle spending they have in mind and help estimate with disclosed assumptions. If someone wants to buy a home in two years, do not infer that home money can withstand the same investment volatility as a 25-year retirement objective.

## 6. Plan delivery and action loop

- **In conversation:** Observations should be brief and useful, with uncertainty; major analyses are reserved for the integrated walkthrough.
- **At the plan milestone:** Explain current position, priorities, conflicts, trade-offs, recommended allocations and a short sequence of practical next actions. Allow the full plan to be opened at any point.
- **Visual model:** Today, Safety and Work Optional are permanent explanatory layers. Income enters on the left, spending leaves on the right and proposed allocations branch to safety, investments and *separate* life goals. Distinguish actual/reported flows, hypotheticals and not-yet-allocated money. This document **does not commission further UX styling**.
- **When a user chooses an action:** Record the planned amount/destination/frequency and how success will be verified. Initially track only fictional/user-reported actions.
- **Future with approval:** Proposed recurring transfers and adjustments must obey scope/amount limits, available-balance checks, bills/pending-debit protection, repeat-action prevention, consent revocation and an audit trail. A read-only connection is never transfer consent. Review and regulatory gates must precede implementation.
- **Monitoring:** A missed action or new transaction signal is evidence to investigate, not proof of the user's motivation; ask appropriately, minimize nagging, adapt or pause after meaningful changes.

## 7. First engineering slice — behavior before visual redesign

**Goal:** Demonstrate a flexible conversational intake with a trustworthy, reviewable fictional financial profile, without expanding the prototype's visual design.

Acceptance checks:

1. User names two goals in one message. The system records *proposed* goals and asks one relevant follow-up, not a fixed dropdown.
2. User interrupts with a question and receives an answer; unresolved intake remains available when they resume.
3. User changes an income or goal amount. The previous value is superseded only after review; dependent simulations are recomputed using validated data.
4. Advisor offers optional account connections *after conversational context*, never implies live linking and permits manual/skip.
5. User chooses “retire.” Advisor asks about desired **monthly spending**, then relevant horizon/other resources instead of “How much does retirement cost?”
6. When information is missing or contradictory, the advisor gives a narrower observation or asks for clarification; it does not produce a false personalized investment allocation.
7. An illustrative $8,500 monthly income and $5,500 spending shows $3,000 before allocations; if $2,000 is earmarked, the remaining $1,000 is explicitly **not assigned**, not assumed spent or invested.
8. Corrections, data origin, consent and reset/discard behavior have focused tests. No LLM controls calculator inputs without user confirmation.
9. No new live provider credentials, sensitive data storage, regulated advice claims, execution permissions, new UI framework or unnecessary dependencies.

**Validation to conduct with real people before claiming success:** comprehension of plan terms; whether users can correct errors; time/effort to establish an accurate picture; conversion from proposal to appropriately completed action; progress/retention over time; trust and harmful/unsuitable recommendations. Record denominators and segmented cohorts; do not equate button clicks with financial outcomes.

## 8. Known open decisions

- Initial customer segment and precise first problem worth paying for.
- Which facts are essential for *which* class of recommendation and who reviews those thresholds.
- Legal/registration/partner approach and disclosures for individualized advice and automation.
- What data access and AI-provider consents are acceptable in a real profile.
- What one follow-through intervention should be tested first, and against what baseline.
- Which fields and interactions belong in the first build versus the later production UX system.

## References (inputs, not governance)

- [CFP Board Code of Ethics and Standards of Conduct](https://www.cfp.net/ethics/code-of-ethics-and-standards-of-conduct) — established professional process and obligations applicable to CFP professionals.
- [CFP Board Guide to the Financial Planning Process](https://www.cfp.net/-/media/files/cfp-board/standards-and-ethics/compliance-resources/guide-to-financial-planning-process.pdf) — expressly illustrative; acknowledges multiple possible ways to exercise professional judgment.
- Repository context: `docs/MASTER_PRD.md`, `docs/MVP_SPEC.md`, `docs/FINANCIAL_RULES.md`, `docs/CONVERSATION.md`, `docs/ARCHITECTURE.md`, `docs/DECISIONS.md`, `docs/RELEASE_GATES.md`.
