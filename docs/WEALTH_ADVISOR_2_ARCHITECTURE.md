# Wealth Advisor 2.0 — Architecture Specification

**Status:** Architecture approved by the founder (via ChatGPT review, October 29, 2026). Items marked
**Proposal** are technical recommendations open to review. **Founder decision** items need explicit
approval before implementation (section 6).
**Technical baseline:** PR #34, `feat/a002-foundation-unified-profile` @ `8db1889`.
**Milestone:** YC demonstration, November 2, 2026. Fictional data only.
**Related:** [`ARCHITECTURE.md`](ARCHITECTURE.md) (original long-term proposal, still valid for
integrations), [`DECISIONS.md`](DECISIONS.md), [`FINANCIAL_PROFILE.md`](FINANCIAL_PROFILE.md),
[`FINANCIAL_RULES.md`](FINANCIAL_RULES.md).

Build the November 2 demo as one conversation-first app on the PR #34 tip. Reuse the tested engine
and unified fact ledger, put goals and actions into that one profile, and replace the three
disconnected screens (`/`, `/intake`, `/prototype`) with a single advisor shell. No rewrite and no
new runtime dependencies.

## Contents

0. [Revision notes](#0-revision-notes)
1. [Product architecture and core principles](#1-product-architecture-and-core-principles)
2. [End-to-end interaction model](#2-end-to-end-interaction-model)
3. [Component diagram and data flow](#3-component-diagram-and-data-flow)
4. [Typed data contracts and AI/engine boundaries](#4-typed-data-contracts-and-aiengine-boundaries)
5. [Mapping to the existing code](#5-mapping-to-the-existing-code)
6. [Decisions, assumptions and remaining risks](#6-decisions-assumptions-and-remaining-risks)
7. [Prioritized backlog and cut line](#7-prioritized-backlog-and-cut-line)
8. [Implementation sequence and acceptance criteria](#8-implementation-sequence-and-acceptance-criteria)
9. [Independent review plan for Codex and Antigravity](#9-independent-review-plan-for-codex-and-antigravity)
10. [November 2 demo readiness criteria and founder walkthrough](#10-november-2-demo-readiness-criteria-and-founder-walkthrough)

## 0. Revision notes

This file is the version-controlled form of the Claude Docs draft "Wealth Advisor 2.0 — Architecture
Specification" (October 29, 2026). From this commit on, this file is the source of truth.

**Corrections from ChatGPT's architecture review**

| Ref | Correction                                                                                                                                             | Where             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- |
| A   | Minimal finances-first onboarding ("Quick numbers", 6 fields) moved to P0; it writes the same ledger as conversation                                   | §2 S1, §7 B6      |
| B   | Debt rate threshold is a versioned, configurable **screening** assumption; unknown rates are an information gap; findings show tradeoffs, not mandates | §4.4, §4.8, §6    |
| C   | Progress provenance split into `user_reported`, `simulated` and `verified`; a report never claims a transfer or a verified balance                     | §4.1, §4.5, §2 S8 |
| D   | Minimal "How this was calculated" panel moved to P0 (inputs, assumptions, method, versions)                                                            | §4.8, §7 B8       |
| E   | Persisted state validated on load, conversation minimized, sensitive identifiers rejected, clear-data function                                         | §4.7, §4.9        |
| F   | Advisor mode shown on every turn and on every mode change; whole demo works without an API key                                                         | §4.6, §4.9, §10   |
| G   | Tiered scope with an explicit cut line, fixed before implementation                                                                                    | §7                |

**Corrections to the golden scenario after an independent recheck** (integer-cent month-by-month
simulation, run outside the codebase)

1. **Desired lifestyle added** ($100,000/yr). The draft listed a Freedom result but no input for it,
   so Freedom would have been `blocked`.
2. **Reserve top-up applies to every reserve-first scenario** (A, C, D), not only C: each ends with
   $30,000 of reserve against a $35,400 post-purchase target.
3. **Post-purchase cash flow added.** Housing rises $900/mo, so monthly room falls to $1,400 (A, B, D)
   or $1,900 (C). Both are below the planned set-aside ($1,500 / $2,000), so the plan must lower the
   contribution after purchase. The draft did not show this.
4. **Scenario B relabeled.** "On time" hid that the safety net falls to 2.0 months at purchase.
5. **Home fund is a separate balance** ($15,000) that is never counted as emergency cash or
   investments. No scenario spends the reserve or investments on the purchase.
6. **Savings milestone is not affordability.** Reaching $60,000 means "down payment and closing cash
   ready", nothing more. No lender, mortgage or price check exists (§6 limitations).
7. **Walkthrough correction** changed from "rent" to "necessities" because rent is not a separate
   profile field; it sits inside necessities.

## 1. Product architecture and core principles

One app, one profile, one advisor. The conversation leads; a persistent **Picture** and **Plan** sit
beside it and never require chatting to reach.

**Approved direction (founder) — not reopened here:** conversation-first hybrid (Chat, Picture,
Plan); two onboarding paths (goal-first, finances-first) converging on one profile; proactive,
permission-based advisor; one source-aware evolving profile; deterministic engine owns all
arithmetic; deterministic scenario modeling; personalized, explainable recommendations;
user-approved actions with measurable progress; modular Next.js monolith reusing PR #34's engine,
resolver, ledger and security safeguards.

**Technical proposals in this spec (open to review):**

| #   | Proposal                                                                                                                                                   | Why                                                                                                               |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| T1  | One client-side `AppState` document (fact ledger, goals, scenarios, actions, progress, events) persisted to `localStorage` behind a `StateStore` interface | Demo needs persistence across reloads with no server data store; the interface lets a database replace it later   |
| T2  | Advisor = one structured-output model call per turn, no function-calling loop                                                                              | Flash-Lite is fast and reliable with JSON Schema output (proven in #32); tool loops add latency and failure modes |
| T3  | The model emits typed _intents_ (ask, propose facts, run scenario, propose actions, show); the client executes them deterministically                      | Keeps every number in the engine; extends the existing grounding contract                                         |
| T4  | Numbers in chat appear as engine-rendered result cards; model prose may only cite figures already in its typed context                                     | Reuses `grounding.ts`; avoids a second model call after a calculation                                             |
| T5  | Recommendations come from an ordered, versioned rule set in code; the model only words and explains them                                                   | Reproducible, testable, defensible as education                                                                   |
| T6  | Goals become first-class profile entities with their own confirmation status                                                                               | A home purchase needs target, saved-to-date, date and post-purchase cost                                          |
| T7  | A scripted advisor (`mode: 'scripted'`) replays the golden path deterministically and is the labeled fallback                                              | The demo cannot depend on a free-tier API or a key                                                                |

**Principles**

1. **Engine owns numbers.** Every figure the user sees comes from a typed, versioned engine function.
   The model never computes.
2. **Missing is not zero.** Unknown inputs block or downgrade a result (`blocked` / `preliminary`)
   and are named. An unknown debt rate is unknown, never "low".
3. **Nothing AI-proposed is silently confirmed.** Facts and goals enter as provisional; the person
   confirms in batch or corrects in words.
4. **Every result is traceable** to fact ids, assumption version and formula version, and the user
   can open a plain explanation of it.
5. **Show the change.** Any recalculation (correction, scenario, logged progress) shows before → after.
6. **Provenance is never upgraded by wording.** "You reported", "Simulated" and "Verified" are
   different states; only provider data can be verified, and none exists in the demo.
7. **Say who is answering.** Gemini, scripted and local-fallback replies are labeled as such.
8. **Reuse before rebuild.** Existing engine, ledger, resolver and grounding stay; screens are
   consolidated.

## 2. End-to-end interaction model

The demo follows Jordan (existing fixture, extended) from "we want to buy a home" to a tracked plan in
about three minutes. Jordan is chosen over Alex because Jordan's numbers create a real tradeoff: an
under-funded reserve competing with a home deadline.

### 2.1 Golden persona — Jordan (fictional)

| Input                                | Value                                                                                        | Source in demo        |
| ------------------------------------ | -------------------------------------------------------------------------------------------- | --------------------- |
| Take-home income                     | $8,500/mo                                                                                    | Chat or Quick numbers |
| Necessities (includes $2,200 rent)   | $4,000/mo                                                                                    | Chat or Quick numbers |
| Other required bills (car payment)   | $500/mo                                                                                      | Chat or Quick numbers |
| Meals out and fun                    | $1,000/mo                                                                                    | Chat or Quick numbers |
| Discretionary travel                 | $700/mo                                                                                      | Chat                  |
| Emergency cash                       | $12,000                                                                                      | Chat or Quick numbers |
| Investments (eligible)               | $90,000                                                                                      | Chat or Quick numbers |
| Desired lifestyle (no work required) | $100,000/yr                                                                                  | Chat                  |
| Car loan                             | $18,000 balance; payment inside other bills; rate unknown                                    | Chat                  |
| Set aside monthly                    | $1,500                                                                                       | Chat                  |
| Home goal                            | $60,000 down payment + closing in 36 months                                                  | Chat                  |
| Home fund already saved              | $15,000, separate from emergency cash and investments                                        | Chat                  |
| Housing after purchase               | $3,100/mo owner cost (mortgage, tax, insurance, upkeep; user estimate) replacing $2,200 rent | Chat                  |

### 2.2 Expected engine results (golden values for tests)

- **Today:** spending $6,200/mo ($4,000 + $500 + $1,000 + $700); room $2,300/mo; set aside $1,500;
  unassigned $800.
- **Safety:** emergency budget $5,000/mo ($4,000 + $500 + 50% × $1,000; travel excluded); runway
  2.4 months ($12,000 ÷ $5,000); 6-month target $30,000; gap $18,000.
- **Freedom:** $90,000 × 4% = $3,600/yr → 0.43 → displayed **0.4 of 12** funded months at $100,000.
- **Home on current path** (reserve first, $1,500/mo): reserve full month 12; home cash ready
  **month 42, 6 months after the 36-month target**.
- **After purchase:** necessities $4,900 ($4,000 − $2,200 + $3,100); emergency budget $5,900;
  6-month target $35,400; spending $7,100 (or $6,600 in scenario C); room $1,400 (or $1,900 in C).
- **After one logged $2,000 contribution to emergency cash:** $14,000 → runway 2.8 months.

### 2.3 Scenarios Jordan compares (all deterministic)

Contributions go to buckets in order; a bucket that reaches its target passes the rest of that
month's money to the next bucket. Month 1 is the first month after the plan starts.

| Scenario                                | Monthly | Reserve full | Home cash ready      | Reserve at purchase | Runway after purchase | Top-up to 6 months | Room after purchase |
| --------------------------------------- | ------- | ------------ | -------------------- | ------------------- | --------------------- | ------------------ | ------------------- |
| A. Current path: reserve, then home     | $1,500  | Month 12     | Month 42 (6 late)    | $30,000             | 5.1 mo                | $5,400             | $1,400              |
| B. Home first, reserve unchanged        | $1,500  | Not funded   | Month 30             | $12,000             | 2.0 mo                | $23,400            | $1,400              |
| C. Trim travel $500; reserve, then home | $2,000  | Month 9      | Month 32             | $30,000             | 5.1 mo                | $5,400             | $1,900              |
| D. Smaller home target ($50,000)        | $1,500  | Month 12     | Month 36 (on target) | $30,000             | 5.1 mo                | $5,400             | $1,400              |

**Tradeoffs the app must state for each scenario**

- A: safest order, but the home goal slips 6 months.
- B: home cash 6 months early, but Jordan moves in with 2.0 months of safety and needs $23,400 more,
  which takes about 17 months at the $1,400 post-purchase room.
- C: on target with a funded pre-purchase reserve, at the cost of $500/mo less travel for 32 months.
- D: on target with no lifestyle change, but a $10,000 smaller down payment and closing budget.
- All: after purchase the $1,500 or $2,000 set-aside is no longer affordable; the plan lowers it to
  the new room and spends the first months topping up the reserve ($5,400 takes 4 months at $1,400 or
  3 months at $1,900).

**Checks the scenarios pass**

- No double counting: the $15,000 home fund, the $12,000 reserve and the $90,000 investments are
  separate buckets; contributions come only from monthly set-aside.
- No unavailable cash: the purchase uses only the home bucket; the reserve and investments are never
  drawn.
- Lever limits: every monthly amount is within that month's room ($2,300, or $2,800 in C before
  purchase).
- Not an affordability claim: "Home cash ready" is the only home verdict (§6).

### 2.4 Stages

Each stage lists UX, advisor behavior, data, engine, UI, state transitions, error handling and
acceptance.

**S1 — Start (goal-first or finances-first)**

- UX: landing with "Start with a goal", "Start with my numbers" and "Load demo household". Fictional
  data banner; one required checkbox ("I'll use fictional details"); the Gemini opt-in sits behind a
  disclosure and is optional.
- Finances-first: a **Quick numbers** card with six fields (take-home income, necessities, other
  required bills, meals out and fun, emergency cash, investments). Each saved field becomes a
  confirmed `manual` fact. The advisor then asks for goals and the remaining facts in conversation.
  This replaces the 17-field form in the demo path.
- Advisor: goal-first opens with "What would you like your money to make possible?"; finances-first
  opens with a one-sentence reading of Today and Safety, then asks about goals.
- Data: none (goal-first) or six manual facts (finances-first). Engine: none until facts exist.
- UI: `Landing`, `ConsentGate`, `QuickNumbersCard`, `ModeBadge`.
- State: `idle → onboarding(goal | numbers) → advising`.
- Errors: send disabled without the fictional-data checkbox, with the reason shown; without a key or
  opt-in the badge reads "Scripted demo advisor".
- Accept: both paths reach the same shell and the same ledger; entering Jordan's six numbers by
  either path gives identical Today and Safety results.

**S2 — Progressive discovery**

- UX: Jordan says "We want to buy a home in about three years; we've saved $15k toward it." The
  advisor proposes a Home goal and asks one question at a time, choosing the question that unblocks
  the most results.
- Advisor: `goals` + `facts` proposals plus an `ask` intent; the next field comes from the engine's
  `missing` lists.
- Data: provisional facts and goals with verbatim evidence.
- Engine: resolver reports `blocked` / `preliminary` per result.
- UI: chat pane; one **batch review card** per turn ("I noted 3 things — Looks right / Edit").
- State: fact `provisional → confirmed | discarded | superseded`.
- Errors: an unparsed amount is asked again in words; annual vs monthly ambiguity is asked, never
  guessed.
- Accept: the golden script captures all inputs in at most 7 user messages; no fact is used as
  confirmed before the person confirms it.

**S3 — Confirmed profile**

- UX: one review card confirms many facts; corrections in words ("actually necessities are $4,200")
  create a pending change shown in the card.
- Advisor: acknowledges the correction and shows what it changes.
- Engine: `resolveFacts` → conflicts and pending changes; nothing is overwritten silently.
- UI: `ReviewCard`, `ProfileDrawer` (every field with source, status, provenance and date).
- Accept: a correction updates every pane in the same render; the superseded value stays in history.

**S4 — Today / Safety / Freedom**

- UX: the Picture pane fills as facts confirm: Today (money in and out, room), Safety (runway,
  target, gap), Freedom (funded months). Goals sit beside the triangle and draw from Today's room.
- Advisor: one-sentence reading of each layer using engine figures only.
- Engine: `calculateEmergency`, `calculateFreedom`, new `calculateCashflow`.
- UI: `PictureTriangle` (from `FlowPyramid`), `LayerDetail`, `GoalsBand`, `HowCalculated`.
- Errors: a blocked layer shows "Needs: emergency cash" with an Ask button, never $0.
- Accept: golden values in §2.2 appear exactly; each figure opens a "How this was calculated" panel.

**S5 — Explainable options**

- UX: "At $1,500 a month the home cash is ready 6 months after your target. Here are three ways to
  close that, and what each costs you."
- Advisor: words the rule-engine output; may not invent, drop or reorder options.
- Engine: `recommend()` returns ranked findings with rule ids, reason codes, information gaps and
  tradeoffs.
- UI: `OptionCards` in chat and in Plan.
- Accept: findings and their order are identical across runs and between Gemini and scripted modes.

**S6 — Scenario comparison**

- UX: A–D side by side: home date, reserve date, safety at purchase, top-up needed, room after
  purchase, what changed, key assumptions.
- Advisor: `run_scenario` / `compare` intents with typed levers; reply cites only the result card.
- Engine: `simulateGoals()` month by month in integer cents; post-purchase check.
- UI: `ScenarioCompare`, `TimelineBar`. Sliders are P0-extended (§7).
- Errors: a lever beyond room is refused with the limit shown ("You have $2,300 of room").
- Accept: §2.3 table reproduced exactly.

**S7 — Personalized action plan**

- UX: Jordan picks C; the advisor proposes a plan; Jordan approves all or individual steps.
- Plan for C:
  1. Trim travel by $500 and set aside $2,000/mo (recurring).
  2. Months 1–9: $2,000/mo to emergency cash until $30,000 (recurring, depends on 1).
  3. Months 10–32: $2,000/mo to the home fund until $60,000 (recurring, depends on 2).
  4. Tell us the car loan's interest rate (information; it may add a debt tradeoff).
  5. After purchase: lower the set-aside to the new room ($1,900) and top up emergency cash by $5,400
     (about 3 months) (depends on 3).
- Engine: `buildPlan(scenario, findings)` with dependencies.
- State: action `proposed → accepted | dismissed`; see §4.5.
- Accept: nothing becomes an action without explicit approval; every step shows its reason.

**S8 — Progress tracking**

- UX: Jordan logs "I moved $2,000 to emergency savings". The app shows "You reported $2,000 to
  emergency cash · not verified". A labeled "Simulate next month" control is P1.
- Engine: a report creates a `manual` fact with provenance `user_reported`; progress is an engine
  re-run, not a counter.
- UI: `PlanChecklist`, progress bar per goal, provenance badge on each logged item.
- Accept: after one report, runway 2.4 → 2.8 months and reserve $14,000 / $30,000 on every pane, each
  labeled "reported"; no text says a transfer occurred or a balance was verified.

**S9 — Reassessment**

- UX: after any change (report, correction, new fact) the advisor shows "What changed" and any
  re-ranked finding. Example: car-loan rate 9% → a debt-rate screening finding appears with its
  tradeoff (§4.4); it does not override the home goal by itself.
- Engine: diff of two `EngineSnapshot`s.
- Accept: reload restores the state; the diff is shown once per change.

## 3. Component diagram and data flow

A Next.js modular monolith with eight modules under `src/lib`, one client state document and one
server route for the advisor. Arrows show the only allowed dependencies; the engine depends on
nothing but its contracts.

```mermaid
flowchart LR
  subgraph Client["Browser (Next.js client)"]
    UI["Advisor shell<br/>Chat | Picture | Plan"]
    Store["state/ AppState store<br/>useReducer + StateStore(localStorage)"]
    Profile["profile/ fact ledger + goals<br/>resolveFacts, toPlanningInputs"]
    Engine["finance/ engine<br/>emergency, freedom, cashflow, simulateGoals"]
    Reco["advice/ rules<br/>recommend, buildPlan"]
    Scen["scenarios/ levers -> engine"]
    Actions["actions/ lifecycle + progress"]
  end
  subgraph Server["Server (Node route)"]
    API["/api/advisor<br/>origin, size, consent, rate, credential checks"]
    Orch["advisor/ orchestrator<br/>gemini | scripted | local"]
    Ground["intake/grounding<br/>typed figure check"]
  end
  Gemini[("Gemini API<br/>fictional data only, optional")]
  UI --> Store
  Store --> Profile --> Engine
  Engine --> Scen
  Engine --> Reco --> Actions
  Scen --> Reco
  UI -- "message + snapshot" --> API --> Orch
  Orch -- "JSON-schema call" --> Gemini
  Orch --> Ground
  Orch -- "reply + intents + provisional facts + mode" --> UI
```

**One turn, step by step**

1. Client sends `{message, history (≤ 12 turns), snapshot}`. The snapshot is the resolved profile
   summary, goals, latest engine results and open findings.
2. `/api/advisor` runs the existing guards (same origin, JSON, 48 KB, rate limit, consent, credential
   patterns).
3. Orchestrator picks a mode: `gemini` (enabled + opt-in + key + under cap), else `scripted` when the
   message matches the demo script, else `local` parser. The chosen mode and any fallback reason are
   returned.
4. The model returns `AdvisorTurn` JSON (§4.6). The server validates it with Zod, checks fact evidence
   against the message and runs `boundProse` grounding on the reply.
5. The client applies intents through the reducer: provisional facts and goals into the ledger;
   `run_scenario` runs in the client engine; `propose_actions` calls `buildPlan`.
6. Derived state recomputes: `resolveFacts → toPlanningInputs → engine → recommend`. The UI renders
   result cards from engine output, not from model text.
7. The store validates and persists `AppState` and appends an `AuditEvent`.

**Why the engine runs in the client:** it is pure TypeScript with no secrets, results are instant,
and no financial profile is stored on a server. The server runs the same functions only to build the
model's grounded context.

## 4. Typed data contracts and AI/engine boundaries

Keep `FinancialFact`, `resolveFacts`, `Prepared<T>` and the assumption set as they are, except the
additions marked below. All money is integer cents; all schemas are Zod with `.strict()`.

### 4.1 Profile, provenance and fact resolution

```ts
// REUSE: src/lib/profile/facts.ts
//   FinancialFact { id, field, value, period?, estimated,
//                   status: provisional|confirmed|superseded|discarded,
//                   source{kind: conversation|manual|provider_import|fictional, ref?},
//                   proposedBy: user|ai|provider|fixture, evidence?, recordedAt, asOf?,
//                   confirmedAt?, confirmedBy?, supersededBy? }
// ADD (Proposal): provenance, so a reported balance can never read as verified
//   provenance: z.enum(['stated', 'user_reported_change', 'provider_verified']).default('stated')
//   - 'stated'               the person described their situation (conversation or manual entry)
//   - 'user_reported_change' the person reported completing an action; amount not verified
//   - 'provider_verified'    from a provider import; not reachable in the demo
//   Simulated outcomes are NEVER facts; they exist only inside ScenarioResult.
// REUSE: resolveFacts(ledger) -> Resolution { fields, conflicts, invalid, invalidFields }
//   ResolvedField already carries factIds and sources; add `provenance` (most cautious wins).

// NEW: src/lib/profile/goals.ts
export const goalSchema = z
  .object({
    id: z.string(),
    kind: z.enum(['home', 'education', 'travel', 'vehicle', 'retirement', 'custom']),
    name: z.string().max(80),
    targetCents: cents.nullable(), // null = missing, never 0
    savedCents: cents.nullable(), // money already set aside for THIS goal only
    targetMonth: z
      .string()
      .regex(/^\d{4}-\d{2}$/)
      .nullable(),
    priority: z.number().int().min(1), // user-orderable
    home: z
      .object({
        currentHousingCents: cents.nullable(), // part of necessities that ends at purchase
        ownerHousingCents: cents.nullable(), // expected monthly cost after purchase
      })
      .strict()
      .optional(), // kind === 'home' only
    status: z.enum(['provisional', 'confirmed', 'discarded', 'cash_ready']),
    proposedBy: z.enum(['user', 'ai', 'fixture']),
    evidence: z.string().max(280).optional(), // redacted
    recordedAt: iso,
    confirmedAt: iso.optional(),
  })
  .strict();

// NEW: src/lib/profile/planning.ts — one adapter replaces three profile shapes
export function toPlanningInputs(
  r: Resolution,
  goals: Goal[],
  a = DEFAULT_ASSUMPTIONS,
): PlanningInputs;
export interface PlanningInputs {
  assumptionsVersion: string;
  emergency: Prepared<EmergencyInput>; // existing
  freedom: Prepared<FreedomInput>; // existing
  cashflow: Prepared<CashflowInput>; // NEW: income, spending parts, set-aside
  goals: Prepared<GoalInput>[]; // NEW: confirmed goals with target + saved
  debts: { balanceCents: number; ratePercent: number | null; paymentTreatment: string | null }[];
  needsConfirmation: NeedsConfirmation[]; // existing
}
```

Rules: confirmed beats provisional; disagreeing confirmed values block the field; `basis:
'preliminary'` whenever a used value is provisional or estimated; current lifestyle defaults to 12 ×
monthly spending parts and is listed in `assumptionsUsed`; a goal's `savedCents` is never added to
emergency cash or investments.

### 4.2 Engine (pure, versioned)

```ts
// REUSE: calculateEmergency, calculateFreedom, projectSpending (FORMULA_VERSION)
// NEW: src/lib/finance/cashflow.ts
calculateCashflow(i: CashflowInput): {
  spendingCents; roomCents; setAsideCents; unassignedCents; deficitCents; formulaVersion;
}
// NEW: src/lib/finance/goals.ts — month by month, integer cents, horizon from assumptions
simulateGoals(i: {
  monthlyCents: number;
  buckets: { id: string; kind: 'reserve' | 'goal' | 'investments'; startCents: number;
             targetCents: number | null; deadlineMonth?: number }[];
  policy: { kind: 'sequential' } | { kind: 'split'; weights: Record<string, number> };
}): {
  months: { m: number; balances: Record<string, number> }[];
  reachedMonth: Record<string, number | null>; // null = not within horizon
  onTarget: Record<string, boolean | null>;
  formulaVersion: string;
}
// NEW: post-purchase check for home goals
postPurchase(i: { necessitiesCents; currentHousingCents; ownerHousingCents; committedCents;
                  diningCents; travelCents; incomeCents; reserveCents; targetMonths }): {
  emergencyBudgetCents; runwayMonths; targetCents; topUpCents; roomCents; formulaVersion;
}
```

### 4.3 Scenarios

```ts
export const scenarioSchema = z
  .object({
    id: z.string(),
    label: z.string().max(60),
    levers: z
      .object({
        monthlySetAsideCents: cents.optional(),
        spendingChanges: z
          .array(z.object({ field: z.enum(FACT_FIELDS), deltaCents: z.number().int() }).strict())
          .max(5),
        goalTargetOverrides: z.record(z.string(), cents),
        order: z.array(z.string()), // bucket priority, e.g. ['reserve', 'home']
        policy: z.enum(['sequential', 'split']),
      })
      .strict(),
    createdBy: z.enum(['user', 'advisor', 'rule']),
  })
  .strict();

export interface ScenarioResult {
  scenarioId: string;
  baseline: EngineSnapshot;
  result: EngineSnapshot;
  changes: { label: string; from: string; to: string }[]; // "what changed"
  goalImpacts: {
    goalId: string;
    reachedMonth: number | null;
    deltaMonths: number | null;
    onTarget: boolean | null;
  }[];
  postPurchase?: { runwayMonths: number; topUpCents: number; roomCents: number };
  tradeoffs: TradeoffCode[]; // e.g. 'goal_delayed', 'thin_safety_at_purchase', 'lifestyle_cut',
  //      'smaller_goal', 'set_aside_exceeds_post_purchase_room'
  assumptionsUsed: string[];
  limitations: string[]; // always includes 'not_an_affordability_check' for home goals
  basis: 'simulated'; // scenario outputs are never facts
  trace: Trace;
}
```

A lever that exceeds room returns `{ status: 'invalid', limitCents }`; it is never clamped silently.

### 4.4 Recommendations (deterministic rules)

```ts
export type RuleId =
  | 'deficit' // spending above income
  | 'info_gap' // a missing or unknown input blocks a result or a comparison
  | 'starter_reserve' // runway below starterReserveMonths
  | 'goal_off_target' // a confirmed goal misses its target month
  | 'reserve_gap' // reserve below the person's chosen target
  | 'debt_rate_screen' // a known rate at or above the screening threshold
  | 'known_commitment' // upcoming known costs
  | 'unassigned_room'; // room not assigned to anything

export interface Finding {
  id: string;
  rule: RuleId;
  rulesVersion: string;
  severity: 'act_now' | 'soon' | 'consider';
  reasonCodes: string[];
  figures: Record<string, number>; // the only numbers the advisor may cite
  gaps: FactField[]; // information that would change this finding
  options: Scenario[]; // 0–3 alternatives, each with its tradeoffs
  relatedGoalIds: string[];
  trace: Trace;
}
recommend(inputs: PlanningInputs, results: EngineSnapshot): Finding[];
```

**Ordering.** Severity first (`act_now`, then `soon`, then `consider`); inside a severity, findings
tied to the person's higher-priority goals come first; remaining ties break by the rule order above.
The model may not reorder findings.

**Debt rules (correction B).**

- A debt with **unknown rate** produces an `info_gap` finding ("We can't compare paying this down with
  your other goals until we know its rate"). It is never treated as low-interest.
- A **known rate at or above** `debtRateScreeningThreshold` (assumption, default 8%, versioned)
  produces a `debt_rate_screen` finding of severity `consider`. It is a prompt to compare, not an
  instruction: its options are scenarios (for example "send the $800 unassigned to the loan") with
  their effect on each goal shown. It does not move ahead of the person's goals by itself.
- A known rate below the threshold produces no finding; the rate is shown in the profile.
- Wording uses "you could compare", never "you should pay off".

**Jordan (golden):** `info_gap` (car-loan rate, soon), `goal_off_target` (home 6 months late, soon),
`reserve_gap` ($18,000, soon), `unassigned_room` ($800, consider). With a 9% rate, `info_gap` is
replaced by `debt_rate_screen` (consider), listed before `unassigned_room` by rule order.

### 4.5 Actions and progress

```ts
export const actionSchema = z
  .object({
    id: z.string(),
    findingId: z.string().optional(),
    scenarioId: z.string().optional(),
    kind: z.enum(['one_time', 'recurring', 'information']),
    title: z.string().max(90),
    why: z.string().max(240), // template from rule + figures
    amountCents: cents.optional(),
    cadence: z.enum(['monthly']).optional(),
    targetBucket: z.string().optional(),
    dependsOn: z.array(z.string()),
    status: z.enum(['proposed', 'accepted', 'dismissed', 'reported_done']),
    history: z.array(
      z
        .object({ at: iso, from: z.string(), to: z.string(), by: z.enum(['user', 'system']) })
        .strict(),
    ),
  })
  .strict();

export const progressEntrySchema = z
  .object({
    id: z.string(),
    actionId: z.string(),
    at: iso,
    amountCents: cents,
    provenance: z.enum(['user_reported', 'simulated', 'provider_verified']),
    factId: z.string().optional(), // present only for 'user_reported' (and future 'provider_verified')
  })
  .strict();
```

- Transitions: `proposed → accepted | dismissed`; `accepted → reported_done` (one-time) or stays
  `accepted` with progress entries (recurring); `information` actions close when the fact is
  confirmed. An action whose `dependsOn` is open cannot be reported done.
- `user_reported` entries create a confirmed `manual` fact with provenance `user_reported_change`
  (the person is the source); labels read "You reported … · not verified".
- `simulated` entries (P1 "Simulate next month") never touch the ledger; they feed a scenario view
  labeled "Simulated".
- `provider_verified` is reserved; nothing in the demo can produce it. No status, label or advisor
  sentence may say a transfer occurred or a balance was verified.
- Progress is always an engine re-run on the ledger, never a stored percentage.

### 4.6 Advisor turn (AI boundary)

```ts
export const advisorTurnSchema = z
  .object({
    mode: z.enum(['gemini', 'scripted', 'local']),
    fallbackReason: fallbackReasonSchema.optional(), // set whenever mode !== requested mode
    reply: z.string().max(1800), // grounded by boundProse
    facts: z.array(proposedFactSchema).max(15), // always provisional, evidence required
    goals: z.array(proposedGoalSchema).max(4),
    intents: z
      .array(
        z.discriminatedUnion('type', [
          z.object({ type: z.literal('ask'), field: z.enum(FACT_FIELDS) }),
          z.object({ type: z.literal('run_scenario'), scenario: scenarioSchema }),
          z.object({ type: z.literal('compare'), scenarioIds: z.array(z.string()).max(4) }),
          z.object({ type: z.literal('propose_actions'), scenarioId: z.string() }),
          z.object({
            type: z.literal('show'),
            view: z.enum(['today', 'safety', 'freedom', 'goals', 'plan']),
          }),
          z.object({ type: z.literal('explain'), findingId: z.string() }),
        ]),
      )
      .max(3),
    notice: z.string().max(500),
  })
  .strict();
```

**The model may:** propose facts and goals with verbatim evidence; choose the next question; request
scenarios with typed levers; choose which findings to explain; word explanations using figures in its
context.

**The model may not:** compute or state any figure absent from context; confirm anything; create,
drop or reorder findings; report actions done; describe money movement or verification as having
happened; claim to be live AI when `mode` is not `gemini`.

**Mode transparency (correction F):** every advisor bubble shows its mode badge ("Gemini · AI",
"Scripted demo advisor", "Local fallback"). A change of mode inserts a one-line system notice with the
reason ("Gemini timed out — switched to the scripted demo advisor"). With no key, the app starts in
scripted mode and says so on the landing page.

### 4.7 Shared state and persistence

```ts
export interface AppState {
  schemaVersion: 1;
  mode: 'demo';
  ledger: FinancialFact[];
  goals: Goal[];
  scenarios: Scenario[];
  selectedScenarioId?: string;
  actions: Action[];
  progress: ProgressEntry[];
  turns: { role: 'user' | 'advisor'; text: string; mode?: string }[]; // last 12 only
  events: AuditEvent[]; // ids and types only, no message text
  consent: { fictionalOnly: boolean; provider: boolean; at?: string };
}
export interface StateStore {
  load(): AppState | null;
  save(s: AppState): void;
  clear(): void;
}
```

- One `useReducer` with typed actions; derived values via memoized selectors.
- `LocalStateStore.load` parses with the Zod schema; any failure, schema mismatch, or a string that
  matches `containsSensitive` discards the stored state and starts fresh with a notice.
- Stored conversation is minimized to the last 12 turns, each redacted with `redactSensitive`.
- If storage is unavailable, an in-memory store is used with a notice.
- "Clear everything" wipes state and storage and says prior Gemini processing cannot be recalled.
- No server-side storage of profiles; no account connections.

### 4.8 Assumption versioning, traceability and "How this was calculated"

Extend the existing `AssumptionSet` (keep version semantics; bump `ASSUMPTIONS_VERSION`):

| Assumption                   | Default | Use                                                |
| ---------------------------- | ------- | -------------------------------------------------- |
| `withdrawalRate`             | 4%      | Existing — Freedom illustration                    |
| `retainedDiningFraction`     | 50%     | Existing — emergency budget                        |
| `emergencyTargetMonths`      | 6       | Existing — until the person chooses                |
| `debtRateScreeningThreshold` | 8%      | New — screening only, never a rule to pay off debt |
| `starterReserveMonths`       | 1       | New — `starter_reserve` finding                    |
| `simulationHorizonMonths`    | 600     | New — `simulateGoals` limit                        |

Every engine output carries:

```ts
interface Trace {
  formulaVersion: string;
  assumptionsVersion: string;
  rulesVersion?: string;
  factIds: string[];
  goalIds: string[];
  assumptionsUsed: string[];
  basis: 'confirmed' | 'preliminary' | 'simulated';
  provenance: ('stated' | 'user_reported_change' | 'provider_verified')[];
}
```

**"How this was calculated" (P0, correction D):** a panel on every headline figure showing (1) the key
inputs with value, source and provenance, (2) the assumptions used in plain words, (3) the method in
one sentence (for example "Emergency cash ÷ monthly emergency budget"), and (4) formula and
assumption versions. Built from `Trace`; no model text.

### 4.9 Privacy, consent and authorization

- Fictional data only for November 2; the landing page and every pane say so.
- Keep all existing guards from `/api/intake` in `/api/advisor` unchanged (same origin, JSON only,
  48 KB limit, rate limit, consent, credential-pattern rejection, no request-body logging).
- One required checkbox (fictional data only) plus the existing separate, optional Google opt-in;
  scripted and local modes need no provider consent and no key.
- Evidence is redacted before storage (`redactSensitive`); facts reject identifier-shaped values
  (`containsSensitive`).
- Authorization for an action is an explicit `accepted` click recorded in `history`; no external
  execution exists in code.
- No real account connections; `lib/integrations` stays hidden and unchanged.

### 4.10 Inconsistencies and missing interfaces found in the code

| #   | Issue                                                                                                          | Where                                                | Resolution                                                                                                |
| --- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| 1   | Two fact models: intake `Fact` (`proposed/estimated/confirmed`, `monthly*Cents`) vs unified `FinancialFact`    | `lib/intake/contracts.ts`, `lib/profile/facts.ts`    | Client state uses `FinancialFact` only; intake wire format converted by `fromIntakeFacts` at the boundary |
| 2   | Goals live only in intake state; no saved amount, date or priority                                             | `lib/intake/contracts.ts` `goalSchema`               | New `profile/goals.ts` (§4.1)                                                                             |
| 3   | Resolver output (`CalculationInputs`) cannot feed dashboard or scenarios, which need a full `FinancialProfile` | `lib/profile/resolve.ts`, `lib/finance/dashboard.ts` | `toPlanningInputs` (§4.1); `compareReserveScenarios` superseded by `simulateGoals`                        |
| 4   | Annual current spending duplicates monthly parts; fixtures disagree ($72,000 vs $74,400 for Jordan)            | `lib/finance/profiles.ts`                            | Derive from monthly parts; fixtures regenerated                                                           |
| 5   | `/prototype` capacity ignores committed costs and debt payments; puts all lifestyle in "meals out"             | `app/prototype/model.ts`                             | Use `calculateCashflow` only                                                                              |
| 6   | Debt rate captured but never used                                                                              | `facts.ts` `debtInterestRate`                        | `info_gap` and `debt_rate_screen` rules (§4.4)                                                            |
| 7   | Action keyed to a scenario id; one action per session in `sessionStorage`                                      | `components/plan-contracts.ts`, `wealth-app.tsx`     | `actionSchema` (§4.5) in `AppState`                                                                       |
| 8   | Layer names differ (Operating/Stability/Long-term vs Today/Safety/Work Optional)                               | `pyramid-view.tsx`, `flow-pyramid.tsx`               | One vocabulary: Today / Safety / Freedom                                                                  |
| 9   | Gemini cap of 30 calls per process and one concurrent call                                                     | `app/api/intake/route.ts`                            | Cap from env; scripted fallback, labeled, on cap                                                          |
| 10  | No provenance distinction between stated facts and reported changes                                            | `lib/profile/facts.ts`                               | `provenance` field (§4.1)                                                                                 |

## 5. Mapping to the existing code

The engine, fact ledger, resolver, grounding and security guards are reused; what gets replaced is
mostly UI shells and two duplicate state models. Baseline: `8db1889` (253 unit tests passing
locally on October 29; CI including Playwright green on GitHub).

| Module                                                          | Today                             | Classification                        | Change                                                                                    |
| --------------------------------------------------------------- | --------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------- |
| `lib/finance/emergency.ts`, `freedom.ts`, `contracts.ts`        | Tested deterministic engine       | **Reuse unchanged**                   | —                                                                                         |
| `lib/finance/assumptions.ts`                                    | One versioned set                 | **Modify**                            | Add 3 assumptions (§4.8), bump version                                                    |
| `lib/finance/scenarios.ts` (`compareReserveScenarios`)          | 3 fixed reserve/invest splits     | **Replace** (keep until callers move) | Superseded by `simulateGoals` + scenario levers                                           |
| `lib/finance/dashboard.ts`, `profiles.ts`                       | Fixture-driven                    | **Modify**                            | Fixtures become seed fact ledgers; derived annual spending                                |
| `lib/profile/facts.ts`, `resolve.ts`                            | Unified ledger + resolver         | **Reuse, small extension**            | Add `provenance` (§4.1)                                                                   |
| `lib/profile/intake-adapter.ts`                                 | Intake → unified facts            | **Reuse**                             | Used at the API boundary                                                                  |
| `lib/profile/goals.ts`, `planning.ts`                           | —                                 | **New**                               | Goals, `toPlanningInputs`                                                                 |
| `lib/intake/grounding.ts`                                       | Typed figure grounding            | **Reuse, extend sources**             | Add scenario and finding figures as typed sources                                         |
| `lib/intake/gemini.ts`, `discovery.ts`, `response-selection.ts` | Intake conversation               | **Modify**                            | Become `lib/advisor/`; schema gains `intents`; scripted mode; golden phrasings            |
| `app/api/intake/route.ts`                                       | Guarded API                       | **Modify**                            | Rename to `/api/advisor`; guards unchanged; cap from env                                  |
| `lib/conversation/*`, `app/api/conversation`                    | Topic-label chat on `/`           | **Replace**                           | Removed from UI; deleted after the demo                                                   |
| `components/wealth-app.tsx`                                     | Root shell, 5 tabs                | **Replace**                           | New `AdvisorShell` (Chat / Picture / Plan)                                                |
| `components/freedom-dashboard.tsx`                              | Freedom hero, projection controls | **Modify / integrate**                | Becomes the Freedom layer detail                                                          |
| `components/pyramid-view.tsx`                                   | Separate pyramid                  | **Replace**                           | By `FlowPyramid`                                                                          |
| `app/prototype/flow-pyramid.tsx`                                | Whiteboard triangle               | **Reuse, move**                       | To `components/picture/`                                                                  |
| `app/prototype/allocation-editor.tsx`, `goals.ts`               | Allocation editor                 | **Modify / integrate**                | Logic replaced by `simulateGoals`; editor UI reused for levers (P0-extended)              |
| `app/prototype/prototype.tsx`, `goal-discovery.tsx`, `model.ts` | Scripted prototype                | **Replace**                           | Route removed from the demo path; scripted mode supersedes it                             |
| `app/intake/intake.tsx`                                         | Conversation UI                   | **Modify / integrate**                | Becomes `ChatPane`; per-fact buttons → batch `ReviewCard`                                 |
| `components/plan-view.tsx`, `plan-contracts.ts`                 | 3 cards + 1 action                | **Replace**                           | `PlanChecklist` + `actionSchema`                                                          |
| `components/profile-form.tsx`                                   | 17-field form                     | **Replace in demo path**              | `QuickNumbersCard` (6 fields) writes manual facts; form file kept until cleanup           |
| `components/connections.tsx`, `lib/integrations/*`              | Plaid/SnapTrade sandbox           | **Defer**                             | Hidden in demo; code and guards unchanged                                                 |
| `app/privacy/page.tsx`                                          | Data notice                       | **Reuse**                             | Copy updated for scripted mode and local storage                                          |
| Unit tests: engine, profile, grounding, regressions             | 253 tests                         | **Reuse**                             | Add golden-journey and contract tests                                                     |
| `tests/*.spec.ts` (Playwright)                                  | Per-route journeys                | **Modify**                            | `prototype.spec` and old `journey.spec` replaced by one golden journey (desktop + mobile) |

## 6. Decisions, assumptions and remaining risks

**Founder decisions still open (material)**

| #   | Decision                                         | Recommendation                                                               | Why it is material                                                           |
| --- | ------------------------------------------------ | ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| F1  | Recommendation rules and wording (§4.4)          | Approve the rule set, ordering and the 8% **screening** default as written   | It is the product's advice posture                                           |
| F2  | Scope commitment for November 2 (§7)             | Commit to Tier 1; build Tier 2 only if Tier 1 is green by October 31 evening | Decides what is cut if time runs out                                         |
| F3  | Golden persona and goal                          | Jordan, home purchase, values in §2                                          | Every test and the walkthrough depend on it                                  |
| F4  | Housing cost after purchase as one user estimate | Accept for the demo; no mortgage model                                       | Without it there is no post-purchase safety check; with a model, scope grows |

**Resolved by the ChatGPT review (no longer open):** live Gemini with a labeled scripted fallback
(F); both onboarding paths in P0 (A); fictional data and local persistence only (E).

**Technical decisions made here** (T1–T7) plus: `/prototype` and the old `/` shell leave
navigation (files stay until post-demo cleanup); no new runtime dependencies; no server persistence;
the PR stack stays unmerged to `main` until after the demo.

**Assumptions**

- The demo runs locally or as a recording; no hosted deployment before November 2.
- Fictional data only; no account connections in the demo path.
- The complete demo runs without a Gemini key (scripted mode). With a key, Gemini
  `gemini-3.5-flash-lite` on the free tier is used for discovery.
- Down payment and closing costs are one target amount.
- Taxes, investment returns, interest on savings and inflation are excluded from goal timelines and
  stated as such.

**Limitations of the golden scenario (stated in the app)**

- "Home cash ready" is not a mortgage approval or an affordability assessment; no price, rate,
  lender ratio or credit check is modeled.
- The $3,100 owner cost is the person's estimate; property tax, insurance and maintenance are assumed
  inside it.
- Income and spending are held constant for 32–42 months; no raises, inflation or new emergencies.
- The car-loan rate is unknown, so no debt tradeoff is computed until it is given.
- Freedom uses an illustrative 4% withdrawal rate; it is not a forecast or a guarantee.

**Remaining risks**

| Risk                                              | Likelihood | Impact | Mitigation                                                                                                |
| ------------------------------------------------- | ---------- | ------ | --------------------------------------------------------------------------------------------------------- |
| Tier 1 overruns the 3 working days                | Medium     | High   | Two parallel tracks; cut line fixed now (§7); Tier 2 dropped if Tier 1 is not green by October 31 evening |
| Gemini latency or quota fails live                | Medium     | Medium | Labeled scripted fallback in the same turn; rehearse with no key                                          |
| Shell consolidation breaks existing browser tests | High       | Medium | Replace per-route specs with one golden journey early (step 6)                                            |
| Model proposes facts the scripted path never sees | Medium     | Medium | Golden script tested in all three modes; batch review catches errors                                      |
| Scope creep into mortgage or debt-payoff modeling | Medium     | High   | Out of scope by rule; logged as post-demo                                                                 |
| Advice-like wording in model prose                | Low        | High   | Grounding plus banned-phrase checks in `boundProse`; Codex reviews prompts                                |
| Reported progress read as verified                | Low        | High   | Provenance badges, no "verified" path in code, review checkpoint R2                                       |

## 7. Prioritized backlog and cut line

About three working days remain (October 30 – November 1). The full P0 list is about 6
developer-days, so it is split into **Tier 1** (the committed minimum end-to-end demo, about 4.5
developer-days, which fits two parallel tracks with a critical path of about 3 days) and **Tier 2**
(built only if Tier 1 is green by the evening of October 31). The cut line is fixed before
implementation starts.

**Tier 1 — committed minimum end-to-end demo**

The journey stays whole: goal or finances → profile → Today/Safety/Freedom → options → scenario
comparison → action plan → progress.

| ID  | Item                                                                                                                  | Track  | Effort | Depends on | Risk   |
| --- | --------------------------------------------------------------------------------------------------------------------- | ------ | ------ | ---------- | ------ |
| B1  | Jordan seed ledger + golden-value tests (§2.2, §2.3)                                                                  | Engine | 0.25 d | —          | Low    |
| B2  | `profile/goals.ts`, `profile/planning.ts`, `provenance` field, `finance/cashflow.ts`                                  | Engine | 0.5 d  | B1         | Low    |
| B3  | `simulateGoals` + `postPurchase` + fixed scenarios A–D with tradeoffs and limitations                                 | Engine | 0.5 d  | B2         | Low    |
| B4  | `advice/` rules (`deficit`, `info_gap`, `goal_off_target`, `reserve_gap`, `unassigned_room`) + `buildPlan`            | Engine | 0.25 d | B3         | Medium |
| B5  | `AppState` reducer, validated `LocalStateStore`, action lifecycle, progress provenance, clear-data                    | UI     | 0.5 d  | B2 (types) | Medium |
| B6  | `AdvisorShell`: landing with both paths, `QuickNumbersCard`, Chat / Picture / Plan, mobile tabs, batch `ReviewCard`   | UI     | 1.0 d  | B5         | High   |
| B7  | Scripted advisor mode + golden script; mode badges and fallback notices; existing intake route reused for discovery   | AI     | 0.25 d | B2         | Medium |
| B8  | `ScenarioCompare` (fixed A–D), `PlanChecklist`, progress reporting, "What changed", minimal "How this was calculated" | UI     | 0.75 d | B3–B6      | Medium |
| B9  | One golden-journey Playwright spec (desktop + 375 px, no API key); retire old route specs                             | Test   | 0.5 d  | B6–B8      | Low    |

Critical path: engine track B1→B4 (1.5 d) runs alongside UI track B5→B7 (1.75 d); then B8→B9 (1.25 d)
= about 3 days.

**Cut line.** Everything below is Tier 2. If Tier 1 is not green by the evening of October 31, Tier 2
is dropped entirely; nothing in Tier 1 is traded for Tier 2.

**Tier 2 — P0-extended, only after Tier 1 is green**

| ID  | Item                                                                                     | Effort | Depends on |
| --- | ---------------------------------------------------------------------------------------- | ------ | ---------- |
| B10 | `/api/advisor` with typed `intents` (scenario, compare, propose actions) for Gemini mode | 0.5 d  | B7         |
| B11 | `debt_rate_screen`, `starter_reserve`, `known_commitment` rules with tradeoff scenarios  | 0.25 d | B4         |
| B12 | Scenario sliders (monthly amount, home target) using the allocation-editor UI            | 0.5 d  | B8         |
| B13 | Local parser handles the golden phrasings (better non-scripted fallback)                 | 0.25 d | B7         |

**P1 — polish if Tier 2 is done**

| ID  | Item                                                                      | Effort | Depends on |
| --- | ------------------------------------------------------------------------- | ------ | ---------- |
| C1  | Full trace view (fact history, every assumption) beyond the minimal panel | 0.25 d | B8         |
| C2  | "Simulate next month" control (simulated provenance only)                 | 0.25 d | B8         |
| C3  | Freedom 10-year spending projection inside Freedom detail                 | 0.25 d | B6         |
| C4  | Accessibility pass and copy tightening                                    | 0.5 d  | B8         |

**Post-demo**

Server persistence with authentication; provider imports into the fact ledger and
`provider_verified` progress; mortgage payment and affordability model; debt payoff modeling;
variable-income formula (needs an approved spec); hosted deployment with access protection; delete
replaced code (`/prototype`, old shell, `lib/conversation`); merge the PR stack to `main`; monitoring
and proactive check-ins; development-dependency audit (#24). PR #36 and the attester work stay
deferred and are not part of this plan.

## 8. Implementation sequence and acceptance criteria

Work on one new application branch from `8db1889` (named at kickoff), one commit per step, `npm run
check` green at every commit. Steps 1–4 (engine) and 5–7 (UI/AI) run in parallel.

| Step | Backlog | Target    | Acceptance criteria                                                                                                                                                                                                                                                                                                         |
| ---- | ------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | B1      | Oct 30 AM | Jordan ledger resolves with no conflicts; tests assert $6,200 spending, $2,300 room, $800 unassigned, $5,000 budget, 2.4 months runway, $30,000 target, $18,000 gap, 0.4 funded months                                                                                                                                      |
| 2    | B2      | Oct 30    | `toPlanningInputs` is `ready` for Jordan; removing necessities gives `blocked` naming the field; the same six values via conversation, Quick numbers and fixture give identical inputs; a goal's saved amount never appears in reserve or investments                                                                       |
| 3    | B3      | Oct 30 PM | Scenarios A–D reproduce §2.3 exactly, including post-purchase runway, top-up and room; a lever over room returns `invalid` with `limitCents`; property test: total contributed = sum of monthly contributions until all targets are met                                                                                     |
| 4    | B4      | Oct 31 AM | Jordan yields `info_gap`, `goal_off_target`, `reserve_gap`, `unassigned_room` in that order; output identical across 100 shuffled-ledger runs; no finding text says "should"                                                                                                                                                |
| 5    | B5      | Oct 30 PM | Reload restores state; corrupt, old-schema or identifier-containing storage starts fresh with a notice; stored turns ≤ 12 and redacted; illegal action transitions rejected; a report creates a `user_reported_change` fact; clear-data empties storage                                                                     |
| 6    | B6      | Oct 31    | Both entry paths reach the shell; Quick numbers with Jordan's six values shows golden Today and Safety; old `/` shell and `/prototype` unreachable from navigation; no horizontal scroll at 375 px                                                                                                                          |
| 7    | B7      | Oct 31    | With no API key the full golden script runs in scripted mode with every bubble labeled; a forced Gemini failure shows a fallback notice and the scripted badge in the same turn; no scripted reply carries the Gemini label                                                                                                 |
| 8    | B8      | Nov 1 AM  | Compare A–D side by side with tradeoffs; choose C → 5 proposed actions with reasons and dependencies; accept; report $2,000 → runway 2.8 and reserve $14,000 / $30,000 on every pane, labeled "reported · not verified"; each headline figure opens "How this was calculated" with inputs, assumptions, method and versions |
| 9    | B9      | Nov 1 AM  | Golden journey passes on desktop and mobile in CI without a key; full suite green; secrets scan clean                                                                                                                                                                                                                       |
| 10   | Freeze  | Nov 1 PM  | Founder walkthrough (§10) passed twice; tag the commit                                                                                                                                                                                                                                                                      |

**Rules for every step:** no new runtime dependencies; no change to `lib/integrations` behavior; no
live provider calls in tests (existing network guard stays); every figure on screen traceable to an
engine function; the commit message lists the acceptance tests added.

## 9. Independent review plan for Codex and Antigravity

Two reviewers, two checkpoints, different lenses: Codex reviews correctness and boundaries in code;
Antigravity reviews the running experience. Neither merges or deploys; findings go back as PR
comments for Claude Code to fix.

| Checkpoint                | When                     | Codex (code)                                                                                                                                                                                               | Antigravity (running app)                                                                                                                                                                                                   |
| ------------------------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1 — Contracts and engine | After step 4 (Oct 31 AM) | Recompute §2.2–§2.3 independently; review `simulateGoals` rounding and horizon; check missing never becomes zero; check rule ordering, debt wording and gap handling match §4.4; confirm no new dependency | —                                                                                                                                                                                                                           |
| R2 — Integrated journey   | After step 9 (Nov 1 AM)  | AI boundary: model cannot confirm facts, create findings or emit ungrounded figures; guards unchanged; storage validation and redaction; provenance cannot reach `provider_verified`; mode labels truthful | Run the golden journey on desktop and 375 px with and without a key; try corrections, a refused lever, reload mid-flow, clear-data; record any figure that differs between panes and any label that overstates verification |

**Each reviewer returns:** findings ranked by severity with a reproduction, the commit reviewed, and
an explicit "no blocking issues" when none. Blocking = wrong figure, unconfirmed fact used as
confirmed, reported progress shown as verified, scripted reply labeled as AI, journey cannot
complete, or a privacy guard bypassed.

**Out of scope for both:** PR #36, attester work, deployment configuration.

## 10. November 2 demo readiness criteria and founder walkthrough

The demo is ready when every box below is ticked on the frozen commit, once with Gemini and once
with no API key.

**Readiness criteria**

- [ ] CI green on the frozen commit: lint, types, unit, build, golden Playwright journey (desktop +
      mobile, no key), secrets scan
- [ ] §2.2 and §2.3 golden values appear exactly in chat cards, Picture and Plan
- [ ] No fact or goal is used as confirmed without a confirm action (checked in the audit log)
- [ ] Every headline figure opens "How this was calculated" with inputs, assumptions, method and
      versions
- [ ] Every advisor bubble shows its mode; a fallback is announced with its reason
- [ ] Reported progress reads "reported · not verified"; no text claims a transfer or verification
- [ ] Reload restores the session; "Clear everything" empties it
- [ ] Fictional-data label on every screen; no money-movement language except "reported" and
      "simulated"
- [ ] Codex and Antigravity R2 reviews closed with no blocking findings
- [ ] Founder walkthrough passed twice in under 3 minutes

**Founder walkthrough (golden path)**

1. Open the app, tick the fictional-data box, choose "Start with a goal". Note the mode badge.
2. Type: "We'd love to buy a home in about three years. We've saved $15k toward it." → Home goal
   proposed.
3. Give income, necessities (including rent), other bills, meals out and travel in one or two
   messages → one review card → Looks right. Today shows $6,200 out and $2,300 room.
4. Give emergency cash $12,000, investments $90,000, desired lifestyle $100,000 a year, car loan
   $18,000 → Safety shows 2.4 months; Freedom 0.4 of 12. Open "How this was calculated" on runway.
5. Give home target $60,000 and owner cost $3,100 → the advisor says home cash is ready in month 42,
   6 months after the target, and asks for the car-loan rate.
6. Correct one value in words ("actually necessities are $4,200") → pending change, confirm, every
   pane updates (spending $6,400, room $2,100); then correct back.
7. Open Compare → A–D with tradeoffs; note B's 2.0-month safety net and every scenario's lower room
   after purchase; pick C.
8. Review the 5 proposed actions; accept all; note the dependency of the post-purchase top-up.
9. Report "$2,000 to emergency savings" → runway 2.8, reserve $14,000 / $30,000, "reported · not
   verified", "What changed" card.
10. Reload the page → everything is still there.
11. Choose "Clear everything", then "Start with my numbers": enter the six Quick numbers → same Today
    and Safety values as step 4.
12. Repeat steps 2–5 with no API key (scripted mode) and confirm every bubble is labeled scripted.

**Founder feedback format:** step number, what you expected, what you saw, screenshot.
