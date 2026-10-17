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

## Founder decisions — conversational financial planning, October 16, 2026

- **F-22 (Founder direction):** Define Wealth Advisor's financial planning workflow around user needs, financial judgment, practical follow-through and real-world validation rather than a borrowed institutional sequence. Keep product design independent while separately satisfying applicable laws, regulatory requirements and professional obligations where relevant.
- **F-23 (Founder direction):** Prioritize a natural, interruptible back-and-forth conversation. Lead with the person's circumstances and ambitions; offer optional financial account connections after initial conversational context, while allowing manual entry.
- **F-24 (Founder direction):** Offer brief useful observations throughout discovery, then deliver a comprehensive financial plan via guided conversational walkthrough with the complete plan accessible at any time.
- **F-25 (Founder direction):** Support multiple life goals while preserving Today, Safety and Work Optional as the main financial picture. For retirement, start from desired **monthly lifestyle spending**, not a demanded lifetime lump-sum cost.
- **F-26 (Founder direction):** Financial follow-through and eventual authorized automation are the differentiator. Make suggested actions understandable and trackable; live execution is future scope subject to separate authorization, provider, security and legal gates.
- **P-11 (Proposed):** Use [the AI-native planning framework](WEALTH_ADVISOR_PLANNING_FRAMEWORK.md) for founder review and the next small conversational-intake implementation slice, without investing further in disposable prototype styling.
