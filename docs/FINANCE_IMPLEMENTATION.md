# Deterministic financial models

Implements Issues #2–#4 calculation foundations from `FINANCIAL_RULES.md`, formula version `2026-10-16.1`. Functions in `src/lib/finance/index.ts` are pure and synchronous; no provider, AI, transfer or trading calls exist here.

All inputs and monetary output are USD integer cents. Ratios retain precision; only displayed monetary results round to nearest cent. Zod rejects invalid, missing, negative, fractional, non-finite or unsafe monetary inputs. Calculated overflow throws `RangeError`. The UI must validate before calculation and present errors rather than retain stale results.

`financialProfileSchema` is the runtime source of truth; `FinancialProfile` is its inferred TypeScript type. `calculateDashboard` returns separate current and desired freedom models, emergency cash model and allocation scenarios. `projectSpending` supports independent annual inflation and lifestyle growth, and specifies the horizon. Profile sources are fictional or manual: the three personas are invented, not customer evidence.

Freedom uses only explicitly eligible investments. Callers must separately classify and reconcile imported assets before using them; emergency savings, restricted assets and duplicate accounts must never be added to eligible investments. Results retain uncapped funded months as well as 0–12 progress. The 4% default is illustrative, with taxes, horizon, inflation, market risk, sequence-of-returns and account-access limitations exposed.

Emergency budget includes essentials, separate committed monthly costs and the selected dining fraction, and excludes discretionary travel. Work-critical/medical travel belongs in essentials or commitments. A zero-surplus shortfall returns `null` refill duration, never Infinity. Reserve target is a user choice rather than an inferred precise risk estimate. Variable income alone never triggers a distressed-mode conclusion.

Known upcoming commitments are separately earmarked from monthly surplus before reserve-refill scenarios begin. Scenarios conservatively round this initial earmarking phase up to complete months; they do not imply a due date has been validated or that residual surplus in the last earmarking month is reused. A full reserve reports zero refill months even when upcoming commitments still need funding; earmarking duration remains separate. A full reserve redirects the surplus to investments in every scenario. Reserve-first, 50/50 split and investment-first otherwise use constant contributions and no returns/interest/new emergencies. `annualizedSteadyStateInvestmentContributionsCents` describes the allocation after earmarking, not contributions in the next twelve months. Inconsistent declared surplus produces a visible cash-flow warning, including a reminder to include required debt payments; hypothetical plans do not verify spendable cash. Duration outputs reject unsafe integers. Current reserve targets and runway remain distinct from upcoming commitments. Excess reserves are reported without moving or implicitly investing them.

This layer does not validate LLM explanations; the conversation layer must use these outputs as authority and prohibit invented numeric claims. This layer does not produce regulated personalized advice.

Run `npm test -- src/lib/finance` for golden numerical, validation, overflow, reserve, scenario and persona tests.
