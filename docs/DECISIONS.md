# Decisions, Preferences and Open Questions

**Rules:** Tag every item. `Founder preference` means expressed intent, not a verified business hypothesis. `Proposed` means assistant recommendation. `Open` is unresolved. Record future changes with date, rationale and links to issues/PRs.

## Founder preferences expressed October 16, 2026

- **F-01:** Build a real company; YC's November 2 deadline is an early milestone, not the destination.
- **F-02:** Present financial position in units of lifestyle time and freedom, distinct from cash reserves and conventional charts.
- **F-03:** Portfolio recurring funding metric may use an illustrative 4% rate, without falsely guaranteeing perpetual sustainability; emergency fund is a separate concept.
- **F-04:** Current vs desired lifestyle should both be represented; account for potential lifestyle creep after income events.
- **F-05:** Use adaptive conversational discovery and targeted concrete self-report when historic transaction data is absent.
- **F-06:** Selectively synthesize new meaningful information; not every user message requires an extraction pass. Surface occasional relevant insights and deeper reports when appropriate.
- **F-07:** Proactively reach out with consent; do not require people to open their accounts regularly. Learn motivations from stated and observed behaviors.
- **F-08:** Be direct and evidence-based when financial habits conflict with goals; recommend one course but allow alternatives.
- **F-09:** Pyramid: operating/checking and cards → liquid emergency reserves → investment accumulation; automate paycheck splitting and allocations when authorized and feasible.
- **F-10:** If emergency savings drop, let user choose suspend / reduce / split investing with modeled refill times; consider upcoming obligations, job insecurity and personal peace of mind.
- **F-11:** Autopilot and Monthly Approval modes. Never overdraft, never invest from protected emergency reserves without explicit target/policy changes, never exceed approved transfer limits.
- **F-12:** Income-stability-aware monitoring; commission and salary are different; adjust only after sustained meaningful deviations, and notify accordingly.
- **F-13:** Emergency reserve based on full essentials plus reduced discretionary dining/entertainment (typically ~50% or less) and no discretionary travel; preserve some affordable joy.
- **F-14:** Emergency Mode responds to job loss/distress, runway, budget, hardship assistance and eventually provider negotiation; early detection from repeated/multiple signals.
- **F-15:** Long-term authorized agent handles entire hardship workflows, escalating for necessary approval; future 'AI Life Advisor' potential, but start focused.
- **F-16:** For development, use ChatGPT, Claude, Codex and one shared private GitHub source of truth; do not use the prior `context-ai-financial-planner` repo for the new company.
- **F-17:** Build Wealth Advisor as an **intelligence and workflow orchestration layer over existing financial institutions and services**. Use external APIs rather than rebuilding bank/broker infrastructure. Customers keep existing brokerage accounts; requiring a new brokerage account is not the initial strategy.
- **F-18:** Prioritize both banking/credit-card information and brokerage/investment holdings. Founder wants API connectivity explored and implemented early, not automatically postponed beyond the November 2 MVP. Read-only access comes before financial execution.

## Founder decisions recorded November 2, 2026

- **F-19:** Advisor screens use plain financial terms: **Monthly income**, **Monthly spending**, **Available to save** (was “room”), **Planned monthly savings** (was “set-aside”) and **Not yet allocated** (was “room not assigned”). Definitions are unchanged; only labels changed. Source: Guided Experiences approval (visual refinement PR on branch `feat/wa2-visual-refinement`).
- **F-20:** The Freedom figure is labeled **Lifestyle coverage** and shown as “X of 12 months per year”: how much of each year eligible investments could pay for at the illustrative 4% annual withdrawal rate, without working. It must never be presented as how long the portfolio would last if spent down (see FINANCIAL_RULES.md). The Today / Safety / Freedom layer names stay (F-02).
- **F-21:** Emergency-savings recommendation (E1): suggest the person’s **confirmed** planned monthly savings when positive, no more than available to save, and not already committed to another plan step; always show the alternative of all available to save and allow a custom amount (never above available to save); explain the trade-off (sooner target vs money kept for other goals); with no suitable amount, ask instead of choosing. Nothing is allocated until the person accepts the plan step. Months come from the existing reserve target and goal simulation; no new formula.
- **F-22:** Retirement journey (R1): Lifestyle coverage comes only from the existing calculateFreedom at the illustrative 4% withdrawal rate. Monthly investment options (confirmed planned savings when they fit, all available to save, or a typed amount, never above available to save) show only the plain sum of twelve months and the coverage that sum would add, with no growth, no forecast and no retirement date; none is labeled recommended. The single investment step has a target (the amount that would cover the whole year) and no months. Reported investment contributions append a confirmed "reported change" fact for eligible investments (idempotent by operation id), are labeled "reported · not verified", and require a confirmed investments balance.

## Founder decisions recorded December 6, 2026

- **F-23:** OpenAI is the sole live conversational AI provider; Gemini is retired from the application runtime. No route sends financial information to Gemini, and its consent controls, labels, disclosures, environment variables and live-provider scripts are removed. Shared validation, progressive intake, fact extraction and the deterministic engine are kept; scripted mode stays for tests, offline demos and the frozen YC release. Gemini's history stays in Git and existing branches. No other provider or provider abstraction is added. (Gemini as a read-only _code reviewer_, F-20/P-10 below, is a separate topic this decision does not change.)
- **F-25:** Sign-in is required throughout the application, except the public authentication pages (`/login`, `/register`, `/forgot-password`, `/check-email`, `/auth/confirm`) and `/privacy`. No public fictional demo route on the authenticated app (the frozen YC demo is a separate, unchanged deployment). Source: founder approval in the final S2 remediation directive for PR #78.
- **F-24:** OpenAI private-beta controls (founder remediation directive for PRs #65–#67): OpenAI needs its own explicit, withdrawable opt-in; OpenAI prose carries no financial figures, so every category-specific figure comes from quoted notes, confirmed facts or engine outputs; typed credentials are redacted before saving or sending; OpenAI stays off on deployments until host access protection and an OpenAI project hard limit are verified (`OPENAI_HOSTED_ACCESS_CONFIRMED`). Details: `docs/OPENAI_INTAKE.md`.

## Proposed engineering/product decisions (not founder-approved)

- **P-01:** Working repository name `wealth-advisor` and responsive web-first stack: Next.js/React/TypeScript + deterministic calculators, later Supabase.
- **P-02:** First demonstration can use manual/fictional data rather than live financial aggregation; deliver usable freedom metric, emergency model and personalized action scenario before more automation.
- **P-03:** No real transfers, portfolio trades, or autonomous negotiations before robust security/integrations/compliance checks.
- **P-04:** Freemium is a pricing hypothesis, not a set price. Avoid assuming universal free plan economics are sustainable.
- **P-05:** Separate `ProfileClaim` and provenance from trusted numeric inputs; require source labels and correction mechanism.
- **P-06:** Evaluate Plaid for initial bank/transaction aggregation and SnapTrade for existing brokerage holdings; validate coverage, availability, terms, pricing and alternatives before committing. Start sandbox adapter work in parallel with the core MVP.
- **P-07:** Target narrow, consented, **read-only** real-account testing only if secure authentication, provider entitlement, privacy disclosures, per-user isolation, disconnection, deletion and error handling have been reviewed. No promise of production connectivity or automated trading for YC.
- **P-08:** Use a minimal normalized financial-data interface, preserve manual/demo fallback, label imported account sources and sync freshness, and guard against duplicated accounts/incorrect classifications.

## Open

- First customer segment; specific pain worth paying for; brand/product name; price and value metric.
- Which portfolio assets count, after taxes, lockups and withdrawal constraints; horizon/rate/inflation settings.
- Consent, alerts and personalization policies; precise MVP AI scope and model/provider.
- Bank/broker API commercial terms, developer access, sandbox realism, cost per linked account, actual institution coverage, data freshness and overlapping provider data.
- Authentication, privacy/legal sign-off, scopes/consent, user-owned token storage and whether a secure real-account pilot can qualify before November 2.
- Regulatory scope and legal counsel/partner approach for advice, taxes, aggregation and future automation.
- What first feature measurably changes follow-through; test with real users.

## Founder priorities clarified October 16, 2026 — engineering discipline and launch trust

- **F-19 (Founder preference):** All AI coding/review agents must take responsibility for security, especially protecting API keys, customer financial information, access tokens and authorization boundaries. Security is never delegated to one reviewer.
- **F-20 (Founder preference):** Prevent AI-generated code bloat, overengineering and needless dependencies. Use Gemini as an independent reviewer alongside Claude, with focus on simplicity and security.
- **F-21 (Founder preference):** Plan customer-facing privacy disclosures, truthful product documentation, and easy subscription cancellation and consumer-protection safeguards before they become legally or operationally necessary.
- **P-09 (Proposed):** Enforce staged demo, real-account and paid-launch release gates in `docs/RELEASE_GATES.md`; require evidence and qualified professional review when applicable rather than an AI's claim of compliance.
- **P-10 (Proposed):** Have Gemini provide read-only reviews by default using `GEMINI.md`, without overlapping Codex development or automatically refactoring.
- **Open:** Exact scope of US state/federal privacy, investment-adviser and consumer subscription laws; provider contracts and regulatory status need qualified case-specific assessment before live operations. Confirm identity, contact channel and legal entity details before publishing consumer policies.
