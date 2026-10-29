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
Specification" (October 29, 2026). From the first commit of this file on, this file is the source of
truth.

### Revision 4 — Codex review of `e48fe2a`

| Finding                                                      | Severity | Correction                                                                                                                                                                                                                                                                                                                                                                                                                                               | Where           |
| ------------------------------------------------------------ | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| Precedence between waiting and reported completion undefined | P2       | Progress (from reports) and readiness (plan sequencing) are separate derived fields, so neither overrides the other. `dependencySatisfied` requires the prerequisite to be in sequence (itself `ready`, recursively) and its progress to meet the condition; ahead-of-plan progress stays visible but satisfies nothing downstream. One display-grouping rule. Acceptance cases for out-of-sequence reports, corrected balances and downstream readiness | §4.5, §8 step 5 |

### Revision 3 — Codex review of `c7591a1`

| Finding                                                        | Severity | Correction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Where                                   |
| -------------------------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| Recurring prerequisites never satisfied; golden report blocked | P2       | Actions store only the person's decision and reports; state is derived (`accepted_not_started`, `waiting`, `active_reported`, `target_reached_reported`, `ended`, `stopped_early`, `done_reported`). Dependencies name a condition (`accepted`, `started`, `target_reached`, `done`). In C, reserve contributions need the travel cut `accepted`; home funding needs the reserve `target_reached`. Dependencies order the plan but never block a report; early reports are recorded as "ahead of plan". Reported progress is never labeled verified | §4.5, §2.4 S7–S8, §8 steps 4, 5, 8, §10 |

### Revision 2 — Codex review of `9efc307`

| Finding                                        | Severity | Correction                                                                                                                                                                                                                                                | Where                  |
| ---------------------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| 1. Quick numbers misses required inputs        | Medium   | Quick numbers now has 8 fields including discretionary travel and the monthly set-aside. Today is `preliminary` while any spending part is missing; timelines are `blocked` until a set-aside is confirmed. No defaults are filled in                     | §2.4 S1, §4.2, §8, §10 |
| 2. Final-month contributions not accounted for | Medium   | Simulator reports allocated and unallocated money per month and in total. C and D finish the home with a partial $1,000 / $500 contribution; the $1,000 remainder is held as "set aside, not assigned" and touches no bucket. Conservation tests required | §2.3, §4.2, §8         |
| 3. Scenario C travel cut has no duration       | Medium   | The $500 cut runs months 1–35: through purchase (month 32) and the post-purchase reserve top-up (months 33–35). Sensitivity table shows earlier restoration                                                                                               | §2.3, §2.4 S7          |
| 4. Post-purchase check bypasses assumptions    | Medium   | `postPurchase` takes the validated `AssumptionSet`, reuses `calculateEmergency`, keeps separate debt payments and is `blocked` when payment treatment is unknown. Acceptance cases for 0%, 50% and 100% retained dining                                   | §4.2, §8               |
| 5. Critical path understated                   | Low      | Types-first step B0 added; documented dependencies now give a 2.75-day critical path on two tracks with fixed file ownership, and 4.75 days if only one session runs                                                                                      | §7, §8                 |

### Revision 1 — ChatGPT architecture review

| Ref | Correction                                                                                                                                             | Where               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------- |
| A   | Minimal finances-first onboarding ("Quick numbers") moved to P0; it writes the same ledger as conversation                                             | §2.4 S1, §7 B6      |
| B   | Debt rate threshold is a versioned, configurable **screening** assumption; unknown rates are an information gap; findings show tradeoffs, not mandates | §4.4, §4.8, §6      |
| C   | Progress provenance split into `user_reported`, `simulated` and `provider_verified`; a report never claims a transfer or a verified balance            | §4.1, §4.5, §2.4 S8 |
| D   | Minimal "How this was calculated" panel moved to P0 (inputs, assumptions, method, versions)                                                            | §4.8, §7 B8         |
| E   | Persisted state validated on load, conversation minimized, sensitive identifiers rejected, clear-data function                                         | §4.7, §4.9          |
| F   | Advisor mode shown on every turn and on every mode change; whole demo works without an API key                                                         | §4.6, §4.9, §10     |
| G   | Tiered scope with an explicit cut line, fixed before implementation                                                                                    | §7                  |

Golden-scenario corrections in revision 1: desired lifestyle input added; the $5,400 top-up applies
to every reserve-first scenario; post-purchase cash flow added; scenario B relabeled; home fund kept
separate; "home cash ready" is not affordability; walkthrough correction uses necessities, not rent.

**Verification method (both revisions):** every figure in §2 was recomputed outside the codebase
with an integer-cent, month-by-month simulation that also checks conservation (contributed =
allocated + unallocated; each bucket's end balance = start + allocated).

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
   and are named. No form or path fills a missing value with a fictional default; demo values enter
   only through the explicit "Load demo household" action and are labeled fictional.
3. **Nothing AI-proposed is silently confirmed.** Facts and goals enter as provisional; the person
   confirms in batch or corrects in words.
4. **Every result is traceable** to fact ids, assumption version and formula version, and the user
   can open a plain explanation of it.
5. **Money is conserved.** Every simulated dollar is either allocated to exactly one bucket or
   reported as unallocated.
6. **Show the change.** Any recalculation (correction, scenario, logged progress) shows before → after.
7. **Provenance is never upgraded by wording.** "You reported", "Simulated" and "Verified" are
   different states; only provider data can be verified, and none exists in the demo.
8. **Say who is answering.** Gemini, scripted and local-fallback replies are labeled as such.
9. **Reuse before rebuild.** Existing engine, ledger, resolver and grounding stay; screens are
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
| Discretionary travel                 | $700/mo                                                                                      | Chat or Quick numbers |
| Emergency cash                       | $12,000                                                                                      | Chat or Quick numbers |
| Investments (eligible)               | $90,000                                                                                      | Chat or Quick numbers |
| Planned monthly set-aside            | $1,500                                                                                       | Chat or Quick numbers |
| Desired lifestyle (no work required) | $100,000/yr                                                                                  | Chat                  |
| Car loan                             | $18,000 balance; payment inside other bills (treatment `included`); rate unknown             | Chat                  |
| Home goal                            | $60,000 down payment + closing in 36 months                                                  | Chat                  |
| Home fund already saved              | $15,000, separate from emergency cash and investments                                        | Chat                  |
| Housing after purchase               | $3,100/mo owner cost (mortgage, tax, insurance, upkeep; user estimate) replacing $2,200 rent | Chat                  |

### 2.2 Expected engine results (golden values for tests)

Assumptions: version `2026-10-28.1` defaults (4% withdrawal, 50% retained meals out and fun,
6-month reserve target), extended in §4.8.

- **Today:** spending $6,200/mo ($4,000 + $500 + $1,000 + $700); room $2,300/mo; set aside $1,500;
  unassigned room $800. If travel is missing: Today is `preliminary`, showing "room before travel
  $3,000" and "travel: not given"; no room total and no timelines are shown.
- **Safety:** emergency budget $5,000/mo ($4,000 + $500 + 50% × $1,000; travel excluded); runway
  2.4 months ($12,000 ÷ $5,000); 6-month target $30,000; gap $18,000.
- **Freedom:** $90,000 × 4% = $3,600/yr → 0.43 → displayed **0.4 of 12** funded months at $100,000.
  Without the desired lifestyle, Freedom is `blocked` ("Needs: desired lifestyle").
- **Home on current path** (reserve first, $1,500/mo): reserve full month 12; home cash ready
  **month 42, 6 months after the 36-month target**.
- **After purchase:** necessities $4,900 ($4,000 − $2,200 + $3,100); emergency budget $5,900;
  6-month target $35,400; spending $7,100 (or $6,600 while C's travel cut lasts); room $1,400 (or
  $1,900).
- **After one reported $2,000 contribution to emergency cash:** $14,000 → runway 2.8 months.

### 2.3 Scenarios Jordan compares (all deterministic)

**Allocation rule.** Each month the set-aside fills buckets in order. A bucket takes only what it
needs to reach its target. Money left after every bucket is full is **unallocated**: it stays in the
person's set-aside as "set aside, not assigned", is shown on the timeline, and is not counted in the
reserve, the home fund, investments, runway, Freedom or the top-up. The plan may offer an optional
action to assign it; nothing assigns it automatically. Month 1 is the first month of the plan; the
purchase happens at the end of the month the home cash is ready.

| Scenario                               | Monthly | Reserve full | Home cash ready      | Final home month      | Unallocated | Reserve at purchase | Runway after | Top-up  | Room after | Top-up months |
| -------------------------------------- | ------- | ------------ | -------------------- | --------------------- | ----------- | ------------------- | ------------ | ------- | ---------- | ------------- |
| A. Current path: reserve, then home    | $1,500  | Month 12     | Month 42 (6 late)    | $1,500                | $0          | $30,000             | 5.1 mo       | $5,400  | $1,400     | 43–46 (4)     |
| B. Home first, reserve unchanged       | $1,500  | Not funded   | Month 30             | $1,500                | $0          | $12,000             | 2.0 mo       | $23,400 | $1,400     | 31–47 (17)    |
| C. Cut travel $500; reserve, then home | $2,000  | Month 9      | Month 32             | $1,000 (+$1,000 left) | $1,000      | $30,000             | 5.1 mo       | $5,400  | $1,900     | 33–35 (3)     |
| D. Smaller home target ($50,000)       | $1,500  | Month 12     | Month 36 (on target) | $500 (+$1,000 left)   | $1,000      | $30,000             | 5.1 mo       | $5,400  | $1,400     | 37–40 (4)     |

**Contribution accounting (conservation)**

| Scenario | Months | Contributed | To reserve | To home | Unallocated |
| -------- | ------ | ----------- | ---------- | ------- | ----------- |
| A        | 42     | $63,000     | $18,000    | $45,000 | $0          |
| B        | 30     | $45,000     | $0         | $45,000 | $0          |
| C        | 32     | $64,000     | $18,000    | $45,000 | $1,000      |
| D        | 36     | $54,000     | $18,000    | $35,000 | $1,000      |

**Post-purchase top-up.** After purchase the set-aside becomes the new room ($1,400, or $1,900 while
C's travel cut lasts) and goes to the reserve until $35,400. The last top-up month needs only part of
the room; the rest is unallocated: A $1,200 used / $200 left; B $1,000 / $400; C $1,600 / $300;
D $1,200 / $200. Pre-purchase remainders (C, D) are not applied, so the top-up stays $5,400.

**Scenario C travel cut — duration and sensitivity.** In the golden scenario the $500 cut (travel
$700 → $200) runs **months 1–35**: through the purchase in month 32 and the three top-up months. The
cut leaves pre-purchase room at $2,800 (set-aside $2,000, $800 unassigned) and post-purchase room at
$1,900 (all of it set aside during the top-up). Travel returns to $700 from month 36.

| Travel restored                     | Home cash ready | Top-up done     | Effect                                |
| ----------------------------------- | --------------- | --------------- | ------------------------------------- |
| After the top-up, month 36 (golden) | Month 32        | Month 35 (3 mo) | —                                     |
| At purchase, month 33               | Month 32        | Month 36 (4 mo) | Top-up one month longer               |
| After the reserve is full, month 10 | Month 39        | Month 43 (4 mo) | Home 3 months after target            |
| Never cut (month 1)                 | Month 42        | Month 46 (4 mo) | Same as A: home 6 months after target |

**Tradeoffs the app must state for each scenario**

- A: safest order, but the home goal slips 6 months.
- B: home cash 6 months early, but Jordan moves in with 2.0 months of safety and needs $23,400 more,
  which takes 17 months at the $1,400 post-purchase room.
- C: on target with a funded pre-purchase reserve, at the cost of $500/mo less travel for 35 months.
- D: on target with no lifestyle change, but a $10,000 smaller down payment and closing budget.
- All: after purchase the $1,500 or $2,000 set-aside no longer fits; the plan lowers it to the new
  room and tops up the reserve first.

**Checks the scenarios pass**

- Conservation: contributed = allocated + unallocated, per month and in total; each bucket's end
  balance = start + allocated.
- No double counting: the $15,000 home fund, the $12,000 reserve, the $90,000 investments and
  unallocated money are separate; contributions come only from the monthly set-aside.
- No unavailable cash: the purchase uses only the home bucket; the reserve, investments and
  unallocated money are never drawn.
- Lever limits: every monthly set-aside is within that month's room ($2,300; $2,800 in C before
  purchase; $1,400 or $1,900 after).
- Not an affordability claim: "Home cash ready" is the only home verdict (§6).

### 2.4 Stages

Each stage lists UX, advisor behavior, data, engine, UI, state transitions, error handling and
acceptance.

**S1 — Start (goal-first or finances-first)**

- UX: landing with "Start with a goal", "Start with my numbers" and "Load demo household". Fictional
  data banner; one required checkbox ("I'll use fictional details"); the Gemini opt-in sits behind a
  disclosure and is optional.
- Finances-first: a **Quick numbers** card with eight empty fields: take-home income, necessities,
  other required bills (including loan payments), meals out and fun, discretionary travel, emergency
  cash, investments, and the monthly amount to set aside. Any field may be left blank; a blank stays
  missing and is never filled with a default. Each saved field becomes a confirmed `manual` fact. The
  advisor then asks for goals, the desired lifestyle and any blanks in conversation. This replaces
  the 17-field form in the demo path.
- Advisor: goal-first opens with "What would you like your money to make possible?"; finances-first
  opens with a one-sentence reading of Today and Safety, names anything missing, then asks about
  goals.
- Data: none (goal-first) or up to eight manual facts (finances-first). Engine: none until facts
  exist.
- UI: `Landing`, `ConsentGate`, `QuickNumbersCard`, `ModeBadge`.
- State: `idle → onboarding(goal | numbers) → advising`.
- Errors: send disabled without the fictional-data checkbox, with the reason shown; without a key or
  opt-in the badge reads "Scripted demo advisor"; a blank travel field makes Today `preliminary`; a
  blank set-aside makes timelines `blocked`.
- Accept: both paths reach the same shell and the same ledger; entering Jordan's eight values by
  either path gives identical Today and Safety results; leaving travel blank shows Today as
  preliminary with "room before travel $3,000"; leaving the set-aside blank shows "Needs: monthly
  set-aside" instead of any timeline.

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
- Accept: the golden script captures all §2.1 inputs in at most 7 user messages; no fact is used as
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
- Errors: a blocked layer shows "Needs: emergency cash" with an Ask button, never $0; a preliminary
  layer is labeled "Preliminary — missing: travel".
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

- UX: A–D side by side: home date, reserve date, safety at purchase, top-up and its months, room
  after purchase, unallocated money, what changed, key assumptions; C shows its travel-cut duration
  and the §2.3 sensitivity table.
- Advisor: `run_scenario` / `compare` intents with typed levers; reply cites only the result card.
- Engine: `simulateGoals()` month by month in integer cents; `postPurchase()`.
- UI: `ScenarioCompare`, `TimelineBar`. Sliders are Tier 2 (§7).
- Errors: a lever beyond room is refused with the limit shown ("You have $2,300 of room"); without a
  confirmed set-aside the comparison shows "Needs: monthly set-aside".
- Accept: §2.3 tables reproduced exactly.

**S7 — Personalized action plan**

- UX: Jordan picks C; the advisor proposes a plan; Jordan approves all or individual steps.
- Plan for C (kinds and dependencies as in §4.5):

  | #   | Action                                                                                                                                | Kind              | Months | Depends on         |
  | --- | ------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ------ | ------------------ |
  | 1   | Cut travel by $500 (to $200/mo); restore it in month 36                                                                               | `spending_change` | 1–35   | —                  |
  | 2   | Set aside $2,000/mo to emergency cash until $30,000                                                                                   | `contribution`    | 1–9    | 1 `accepted`       |
  | 3   | Set aside $2,000/mo to the home fund until $60,000; month 32 needs $1,000 and the other $1,000 stays set aside, not assigned          | `contribution`    | 10–32  | 2 `target_reached` |
  | 4   | Tell us the car loan's interest rate (it may add a debt tradeoff)                                                                     | `information`     | —      | —                  |
  | 5   | After purchase, set aside the new room, $1,900/mo, to emergency cash until $35,400 ($1,900, $1,900, then $1,600 with $300 unassigned) | `contribution`    | 33–35  | 3 `target_reached` |
  | 6   | Optional, not pre-selected: assign the $1,000 left in month 32 to the top-up (would make it $4,400)                                   | `one_time`        | 33     | 3 `target_reached` |

  Action 2 depends on the travel cut being **accepted**, not finished: contributions can be reported
  while the cut is accepted or active. Home funding (3) becomes ready only when the reserve reaches
  $30,000 in the engine. The top-up (5) waits for the home target.

- Engine: `buildPlan(scenario, findings)` with kinds, dependencies, targets and end months;
  `actionView` and `dependencySatisfied` derive progress, readiness and grouping.
- State: `decision` `proposed → accepted | dismissed`; everything else derived (§4.5).
- Accept: nothing becomes an action without explicit approval; every step shows its reason, its
  months and what it waits for; step 6 is shown unselected and the $5,400 top-up stands unless the
  person accepts it.

**S8 — Progress tracking**

- UX: after accepting the plan, the travel cut shows "Accepted — not started". Jordan taps "I've
  started" on it → "Started · you reported". Jordan then reports "I moved $2,000 to emergency
  savings" on action 2 → "You reported $2,000 to emergency cash · not verified"; action 2 shows
  "Started · you reported"; action 3 shows "Waiting — starts when emergency cash reaches $30,000
  (now $14,000, reported)". A labeled "Simulate next month" control is P1.
- Engine: a contribution report creates a `manual` fact with provenance `user_reported_change`; a
  start report creates a progress entry only (no balance changes); states and progress are engine
  re-runs, not counters.
- UI: `PlanChecklist` (Next up / Waiting / Done groups), progress bar per goal, provenance badge on
  each logged item.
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
    Engine["finance/ engine<br/>emergency, freedom, cashflow,<br/>simulateGoals, postPurchase"]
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

Keep `FinancialFact`, `resolveFacts`, `Prepared<T>`, `calculateEmergency` and the assumption set as
they are, except the additions marked below. All money is integer cents; all schemas are Zod with
`.strict()`. These contracts land first, as step B0 (§7), so both build tracks code against them.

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
export function toPlanningInputs(r: Resolution, goals: Goal[], a: AssumptionSet): PlanningInputs;
export interface PlanningInputs {
  assumptions: AssumptionSet; // the validated, versioned set every downstream call receives
  emergency: Prepared<EmergencyInput>; // existing; blocked when debt payment treatment is unknown
  freedom: Prepared<FreedomInput>; // existing
  cashflow: CashflowInput; // NEW: income + spending parts, each number | null (null = missing)
  setAsideCents: number | null; // null = missing; timelines are blocked
  goals: Prepared<GoalInput>[]; // NEW: confirmed goals with target + saved
  debts: { balanceCents: number; ratePercent: number | null; paymentTreatment: string | null }[];
  needsConfirmation: NeedsConfirmation[]; // existing
}
```

Rules: confirmed beats provisional; disagreeing confirmed values block the field; `basis:
'preliminary'` whenever a used value is provisional or estimated; current lifestyle defaults to 12 ×
monthly spending parts only when all parts are known, and is listed in `assumptionsUsed`; a goal's
`savedCents` is never added to emergency cash or investments; no missing field is replaced by a
fixture or default value.

### 4.2 Engine (pure, versioned)

```ts
// REUSE unchanged: calculateEmergency, calculateFreedom, projectSpending (FORMULA_VERSION)

// NEW: src/lib/finance/cashflow.ts
interface CashflowInput {
  incomeCents: number | null;
  necessitiesCents: number | null;
  committedCents: number | null;
  separateDebtPaymentsCents: number | null; // 0 when treatment is 'included'
  diningCents: number | null;
  travelCents: number | null;
}
calculateCashflow(i: CashflowInput, setAsideCents: number | null): {
  status: 'complete' | 'preliminary' | 'blocked'; // blocked: income or necessities missing
  missing: ('committed' | 'separateDebtPayments' | 'dining' | 'travel')[];
  knownSpendingCents: number;
  spendingCents: number | null; // null unless complete
  roomCents: number | null; // null unless complete
  roomBeforeMissingCents: number; // shown only with a "preliminary" label
  setAsideCents: number | null;
  unassignedRoomCents: number | null; // room − set-aside, only when complete and set-aside known
  setAsideExceedsRoom: boolean | null;
  formulaVersion: string;
};

// NEW: src/lib/finance/goals.ts — month by month, integer cents, horizon from assumptions
simulateGoals(i: {
  monthlyCents: (month: number) => number; // set-aside per month (lets C change after purchase)
  buckets: { id: string; kind: 'reserve' | 'goal'; startCents: number; targetCents: number;
             deadlineMonth?: number }[]; // filled in this order
  horizonMonths: number; // assumptions.simulationHorizonMonths
}): {
  months: {
    m: number;
    contributedCents: number;
    allocatedCents: Record<string, number>; // per bucket this month
    unallocatedCents: number; // contributed − Σ allocated, ≥ 0
    balances: Record<string, number>;
  }[];
  totals: { contributedCents: number; allocatedCents: Record<string, number>;
            unallocatedCents: number };
  reachedMonth: Record<string, number | null>; // null = not within horizon
  onTarget: Record<string, boolean | null>;
  formulaVersion: string;
};
// Invariants (tested): per month and in total, contributedCents = Σ allocatedCents +
// unallocatedCents; each bucket's final balance = startCents + total allocated; a bucket never
// exceeds its target; unallocated money is never added to any bucket, runway or top-up.

// NEW: post-purchase check for home goals — reuses calculateEmergency
postPurchase(
  base: Prepared<EmergencyInput>, // from toPlanningInputs: same separate-debt handling and blocking
  home: { currentHousingCents: number; ownerHousingCents: number },
  reserveAtPurchaseCents: number, // simulateGoals balance; excludes unallocated money
  cashflow: CashflowInput,
  a: AssumptionSet, // validated with assumptionSetSchema; version recorded in the trace
): Prepared<{
  emergency: ReturnType<typeof calculateEmergency>; // budget, runway, target, shortfall (= top-up)
  roomCents: number | null; // post-purchase room; null if cashflow is not complete
  topUpCents: number;
  formulaVersion: string;
  assumptionsVersion: string;
}>;
// Implementation rule: calculateEmergency({ ...base.input,
//   monthlyEssentialsCents: base.input.monthlyEssentialsCents − currentHousing + ownerHousing,
//   emergencySavingsCents: reserveAtPurchaseCents,
//   retainedDiningFraction: a.retainedDiningFraction,
//   emergencyTargetMonths: the person's confirmed months, else a.emergencyTargetMonths })
// - base 'blocked' (e.g. debt payment reported but treatment unknown) → result 'blocked'
// - monthlySeparateDebtPaymentsCents is carried over unchanged from base
// - currentHousing > necessities → 'invalid'; owner housing below current housing is allowed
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
          .array(
            z
              .object({
                field: z.enum(FACT_FIELDS),
                deltaCents: z.number().int(),
                fromMonth: z.number().int().min(1),
                throughMonth: z.union([
                  z.number().int().min(1),
                  z.literal('purchase'),
                  z.literal('topup_complete'), // golden C: travel cut lasts through the top-up
                ]),
              })
              .strict(),
          )
          .max(5),
        goalTargetOverrides: z.record(z.string(), cents),
        order: z.array(z.string()), // bucket priority, e.g. ['reserve', 'home']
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
  contributions: {
    contributedCents: number;
    allocatedCents: Record<string, number>;
    unallocatedCents: number;
  };
  postPurchase?: {
    runwayMonths: number;
    topUpCents: number;
    roomCents: number;
    topUpMonths: { from: number; through: number } | null;
  };
  spendingChangeWindows: {
    field: string;
    deltaCents: number;
    fromMonth: number;
    throughMonth: number;
  }[];
  tradeoffs: TradeoffCode[]; // e.g. 'goal_delayed', 'thin_safety_at_purchase', 'lifestyle_cut',
  //      'smaller_goal', 'set_aside_exceeds_post_purchase_room'
  assumptionsUsed: string[];
  limitations: string[]; // always includes 'not_an_affordability_check' for home goals
  basis: 'simulated'; // scenario outputs are never facts
  trace: Trace;
}
```

A lever that exceeds room in any month returns `{ status: 'invalid', month, limitCents }`; it is
never clamped silently. A scenario without a confirmed set-aside returns `blocked` with
`missing: ['savingsContribution']`.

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

**Debt rules.**

- A debt with **unknown rate** produces an `info_gap` finding ("We can't compare paying this down with
  your other goals until we know its rate"). It is never treated as low-interest.
- A **known rate at or above** `debtRateScreeningThreshold` (assumption, default 8%, versioned)
  produces a `debt_rate_screen` finding of severity `consider`. It is a prompt to compare, not an
  instruction: its options are scenarios (for example "send the $800 unassigned room to the loan")
  with their effect on each goal shown. It does not move ahead of the person's goals by itself.
- A known rate below the threshold produces no finding; the rate is shown in the profile.
- Wording uses "you could compare", never "you should pay off".

**Jordan (golden):** `info_gap` (car-loan rate, soon), `goal_off_target` (home 6 months late, soon),
`reserve_gap` ($18,000, soon), `unassigned_room` ($800, consider). With a 9% rate, `info_gap` is
replaced by `debt_rate_screen` (consider), listed before `unassigned_room` by rule order.

### 4.5 Actions and progress

Recurring commitments are never "done" in one step. The stored action records only what the person
decided and reported; its current state, and whether it satisfies a dependency, are **derived** on
every render from that record, the engine results and the plan month.

```ts
export const actionSchema = z
  .object({
    id: z.string(),
    findingId: z.string().optional(),
    scenarioId: z.string().optional(),
    kind: z.enum([
      'one_time', // a single step, e.g. "Open a separate savings bucket"
      'spending_change', // recurring change to a spending field, e.g. travel −$500 for months 1–35
      'contribution', // recurring money toward a bucket until its target
      'information', // tell us a fact, e.g. the car-loan rate
    ]),
    title: z.string().max(90),
    why: z.string().max(240), // template from rule + figures
    amountCents: cents.optional(), // monthly amount (spending_change delta or contribution)
    fromMonth: z.number().int().min(1).optional(),
    throughMonth: z.number().int().min(1).optional(), // spending_change: always stated
    targetBucket: z.string().optional(), // contribution: 'reserve' | goal id
    targetCents: cents.optional(), // contribution: e.g. 3_000_000 for the reserve
    optional: z.boolean(), // shown unselected; never pre-accepted
    dependsOn: z.array(
      z
        .object({
          actionId: z.string(),
          condition: z.enum(['accepted', 'started', 'target_reached', 'done']),
        })
        .strict(),
    ),
    decision: z.enum(['proposed', 'accepted', 'dismissed']), // the person's choice
    startReport: z
      .object({ at: iso, provenance: z.literal('user_reported') })
      .strict()
      .optional(),
    stopReport: z
      .object({ at: iso, provenance: z.literal('user_reported') })
      .strict()
      .optional(),
    doneReport: z
      .object({ at: iso, provenance: z.literal('user_reported') })
      .strict()
      .optional(),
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
    kind: z.enum(['contribution', 'started', 'stopped', 'done']),
    amountCents: cents.optional(), // contribution only
    provenance: z.enum(['user_reported', 'simulated', 'provider_verified']),
    factId: z.string().optional(), // contribution with 'user_reported' only (future: verified)
    aheadOfPlan: z.boolean(), // true when reported while a dependency was not yet satisfied
  })
  .strict();

// Derived, never stored: src/lib/actions/state.ts
// Two independent dimensions. Progress is what the person reported; readiness is plan sequencing.
// Neither overrides the other, so no precedence between them is needed.
export type ActionProgress =
  | 'not_started' // accepted; nothing reported yet ("Accepted — not started")
  | 'active_reported' // the person reported starting it, or reported a first contribution
  | 'target_reached_reported' // contribution: engine shows the bucket at target, from reported facts
  | 'ended' // spending_change: plan month is past throughMonth, or the person reported ending it
  | 'stopped_early' // the person reported stopping before throughMonth or before the target
  | 'done_reported'; // one_time / information: the person reported it done, or the fact is confirmed
export type ActionReadiness = 'ready' | 'waiting';
export interface ActionView {
  decision: 'proposed' | 'accepted' | 'dismissed';
  progress: ActionProgress | null; // null unless decision is 'accepted'
  readiness: ActionReadiness | null; // null unless decision is 'accepted'
  group: 'next_up' | 'waiting' | 'done' | 'not_in_plan'; // display grouping, rule below
  aheadOfPlan: boolean; // progress beyond not_started while readiness is 'waiting'
}
export function actionView(a: Action, ctx: PlanContext): ActionView;
export function dependencySatisfied(d: Dependency, ctx: PlanContext): boolean;
// PlanContext = { actions, engine: EngineSnapshot, planMonth }. The plan's dependency graph must
// be acyclic; buildPlan rejects a cycle. Views are computed in topological order.
```

**Progress rules (derived from reports and the engine; recomputed whenever the ledger, engine or
plan month changes; independent of dependencies)**

| Kind              | Becomes `active_reported` when                 | Finishes as                                                                                                                                        |
| ----------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `spending_change` | the person reports starting it (`startReport`) | `ended` after `throughMonth` or when the person reports ending it on schedule; `stopped_early` if reported earlier (triggers reassessment)         |
| `contribution`    | the first contribution is reported             | `target_reached_reported` while the engine's resolved bucket balance ≥ `targetCents`; reverts to `active_reported` if a later correction lowers it |
| `one_time`        | —                                              | `done_reported` on `doneReport`                                                                                                                    |
| `information`     | —                                              | `done_reported` when the requested fact is confirmed                                                                                               |

`not_started` and `active_reported` are always shown differently: "Accepted — not started" versus
"Started · you reported". No progress value is permanent for recurring kinds; a correction can move a
contribution from `target_reached_reported` back to `active_reported`.

**Readiness and `dependencySatisfied` (deterministic)**

1. `readiness(A)` is `ready` when every dependency of A is satisfied, otherwise `waiting`. An action
   with no dependencies is `ready` once accepted.
2. `dependencySatisfied({actionId: P, condition})` is true only when **both** hold:
   - **P is itself in sequence:** P is accepted and `readiness(P)` is `ready` (evaluated recursively,
     so the whole chain above P must be satisfied); and
   - **P's progress meets the condition:**

     | Condition        | P's progress must be                                                             |
     | ---------------- | -------------------------------------------------------------------------------- |
     | `accepted`       | any value (P is accepted and not dismissed)                                      |
     | `started`        | `active_reported`, `target_reached_reported` or `ended`                          |
     | `target_reached` | `target_reached_reported` (engine reads the confirmed ledger, including reports) |
     | `done`           | `done_reported`                                                                  |

3. Consequence: progress reported **ahead of plan** is real and stays visible, but it never satisfies
   a dependency while the reporting action is itself `waiting`. A dismissed or proposed prerequisite
   satisfies nothing.
4. Everything is recomputed from current facts on each change, so a correction moves readiness in
   either direction; nothing is latched.

**Display grouping (one rule, in this order):** `not_in_plan` if the decision is `proposed` or
`dismissed`; else `waiting` if readiness is `waiting` (with an "ahead of plan" badge and the reported
progress when `aheadOfPlan`); else `done` if progress is `target_reached_reported`, `ended` or
`done_reported`; else `next_up`. `stopped_early` shows in `next_up` with a reassessment prompt.

**Dependencies sequence the plan; they never block a report.** If the person reports progress on a
waiting action, the report is recorded, its fact is created, the entry has `aheadOfPlan: true`, the
action shows "reported ahead of plan" and the advisor reassesses. Reports are rejected only for a
`proposed` or `dismissed` action (the person must accept it first, which is one click on the report
form) or an invalid amount.

**Worked case (Codex):** Jordan reports the home fund at $60,000 while emergency cash is $14,000.
Action 3: progress `target_reached_reported`, readiness `waiting` (action 2 has not reached
$30,000), group `waiting`, badge "Home target reached · reported ahead of plan". Action 5 depends on
action 3 `target_reached`; action 3 is not in sequence, so action 5 is `waiting` too, and the
advisor points out that the reserve is still $16,000 short. When reported contributions bring
emergency cash to $30,000, action 2 is `done`, action 3 becomes `ready` and `done`, and action 5
becomes `ready`. If a correction then lowers emergency cash below $30,000, actions 3 and 5 return
to `waiting`.

- `user_reported` entries create a confirmed `manual` fact with provenance `user_reported_change`
  (the person is the source); labels read "You reported … · not verified". A reserve that reaches its
  target through reported facts reads "Target reached · based on your reports", never "verified".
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

**Mode transparency:** every advisor bubble shows its mode badge ("Gemini · AI", "Scripted demo
advisor", "Local fallback"). A change of mode inserts a one-line system notice with the reason
("Gemini timed out — switched to the scripted demo advisor"). With no key, the app starts in scripted
mode and says so on the landing page.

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

Extend the existing `AssumptionSet` (keep version semantics; bump `ASSUMPTIONS_VERSION`). Every
engine function that uses a default receives the validated set as an argument; none reads a constant.

| Assumption                   | Default | Use                                                    |
| ---------------------------- | ------- | ------------------------------------------------------ |
| `withdrawalRate`             | 4%      | Existing — Freedom illustration                        |
| `retainedDiningFraction`     | 50%     | Existing — emergency budget, before and after purchase |
| `emergencyTargetMonths`      | 6       | Existing — until the person chooses                    |
| `debtRateScreeningThreshold` | 8%      | New — screening only, never a rule to pay off debt     |
| `starterReserveMonths`       | 1       | New — `starter_reserve` finding                        |
| `simulationHorizonMonths`    | 600     | New — `simulateGoals` limit                            |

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
  missing: string[]; // inputs whose absence made the result preliminary or blocked
  provenance: ('stated' | 'user_reported_change' | 'provider_verified')[];
}
```

**"How this was calculated" (P0):** a panel on every headline figure showing (1) the key inputs with
value, source and provenance, (2) anything missing, (3) the assumptions used in plain words, (4) the
method in one sentence (for example "Emergency cash ÷ monthly emergency budget"), and (5) formula and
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
| 11  | `compareReserveScenarios` drops the final month's remainder implicitly (no unallocated output)                 | `lib/finance/scenarios.ts`                           | `simulateGoals` reports unallocated money (§4.2)                                                          |

## 5. Mapping to the existing code

The engine, fact ledger, resolver, grounding and security guards are reused; what gets replaced is
mostly UI shells and two duplicate state models. Baseline: `8db1889` (253 unit tests passing locally
on October 29; CI including Playwright green on GitHub).

| Module                                                          | Today                             | Classification                        | Change                                                                                    |
| --------------------------------------------------------------- | --------------------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------- |
| `lib/finance/emergency.ts`, `freedom.ts`, `contracts.ts`        | Tested deterministic engine       | **Reuse unchanged**                   | `calculateEmergency` also powers `postPurchase`                                           |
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
| `app/prototype/allocation-editor.tsx`, `goals.ts`               | Allocation editor                 | **Modify / integrate**                | Logic replaced by `simulateGoals`; editor UI reused for levers (Tier 2)                   |
| `app/prototype/prototype.tsx`, `goal-discovery.tsx`, `model.ts` | Scripted prototype                | **Replace**                           | Route removed from the demo path; scripted mode supersedes it                             |
| `app/intake/intake.tsx`                                         | Conversation UI                   | **Modify / integrate**                | Becomes `ChatPane`; per-fact buttons → batch `ReviewCard`                                 |
| `components/plan-view.tsx`, `plan-contracts.ts`                 | 3 cards + 1 action                | **Replace**                           | `PlanChecklist` + `actionSchema`                                                          |
| `components/profile-form.tsx`                                   | 17-field form                     | **Replace in demo path**              | `QuickNumbersCard` (8 fields) writes manual facts; form file kept until cleanup           |
| `components/connections.tsx`, `lib/integrations/*`              | Plaid/SnapTrade sandbox           | **Defer**                             | Hidden in demo; code and guards unchanged                                                 |
| `app/privacy/page.tsx`                                          | Data notice                       | **Reuse**                             | Copy updated for scripted mode and local storage                                          |
| Unit tests: engine, profile, grounding, regressions             | 253 tests                         | **Reuse**                             | Add golden-journey, conservation and contract tests                                       |
| `tests/*.spec.ts` (Playwright)                                  | Per-route journeys                | **Modify**                            | `prototype.spec` and old `journey.spec` replaced by one golden journey (desktop + mobile) |

## 6. Decisions, assumptions and remaining risks

**Founder decisions still open (material)**

| #   | Decision                                         | Recommendation                                                                                                     | Why it is material                                                           |
| --- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| F1  | Recommendation rules and wording (§4.4)          | Approve the rule set, ordering and the 8% **screening** default as written                                         | It is the product's advice posture                                           |
| F2  | Scope and staffing for November 2 (§7)           | Commit to Tier 1 on two parallel Claude Code sessions; Tier 2 only if Tier 1 is green by the October 31 checkpoint | Tier 1 needs 4.75 developer-days; one session alone cannot finish it in time |
| F3  | Golden persona and goal                          | Jordan, home purchase, values in §2, including C's travel cut through month 35                                     | Every test and the walkthrough depend on it                                  |
| F4  | Housing cost after purchase as one user estimate | Accept for the demo; no mortgage model                                                                             | Without it there is no post-purchase safety check; with a model, scope grows |

**Resolved by the ChatGPT review (no longer open):** live Gemini with a labeled scripted fallback;
both onboarding paths in P0; fictional data and local persistence only.

**Technical decisions made here** (T1–T7) plus: unallocated money is held separately and never
auto-assigned; `/prototype` and the old `/` shell leave navigation (files stay until post-demo
cleanup); no new runtime dependencies; no server persistence; the PR stack stays unmerged to `main`
until after the demo.

**Assumptions**

- The demo runs locally or as a recording; no hosted deployment before November 2.
- Fictional data only; no account connections in the demo path.
- The complete demo runs without a Gemini key (scripted mode). With a key, Gemini
  `gemini-3.5-flash-lite` on the free tier is used for discovery.
- Down payment and closing costs are one target amount.
- Taxes, investment returns, interest on savings and inflation are excluded from goal timelines and
  stated as such.
- Unallocated money stays in the person's everyday account in the model; it earns nothing and is
  available to them.

**Limitations of the golden scenario (stated in the app)**

- "Home cash ready" is not a mortgage approval or an affordability assessment; no price, rate,
  lender ratio or credit check is modeled.
- The $3,100 owner cost is the person's estimate; property tax, insurance and maintenance are assumed
  inside it.
- Income and spending are held constant for 35–47 months except the stated travel cut; no raises,
  inflation or new emergencies.
- The car-loan rate is unknown, so no debt tradeoff is computed until it is given.
- Freedom uses an illustrative 4% withdrawal rate; it is not a forecast or a guarantee.

**Remaining risks**

| Risk                                                        | Likelihood | Impact | Mitigation                                                                                           |
| ----------------------------------------------------------- | ---------- | ------ | ---------------------------------------------------------------------------------------------------- |
| Tier 1 overruns its 2.75-day critical path (0.25 day slack) | Medium     | High   | B0 contracts first; fixed file ownership; daily checkpoints; Tier 2 dropped at October 31 checkpoint |
| Parallel sessions conflict or one session is unavailable    | Medium     | High   | File ownership per track (§7); if only one session runs, F2 must cut scope before starting           |
| Gemini latency or quota fails live                          | Medium     | Medium | Labeled scripted fallback in the same turn; rehearse with no key                                     |
| Shell consolidation breaks existing browser tests           | High       | Medium | Replace per-route specs with one golden journey (B9)                                                 |
| Model proposes facts the scripted path never sees           | Medium     | Medium | Golden script tested in all three modes; batch review catches errors                                 |
| Scope creep into mortgage or debt-payoff modeling           | Medium     | High   | Out of scope by rule; logged as post-demo                                                            |
| Advice-like wording in model prose                          | Low        | High   | Grounding plus banned-phrase checks in `boundProse`; Codex reviews prompts                           |
| Reported progress read as verified                          | Low        | High   | Provenance badges, no "verified" path in code, review checkpoint R2                                  |

## 7. Prioritized backlog and cut line

About three working days remain (October 30 – November 1). **Tier 1** is the committed minimum
end-to-end demo: 4.75 developer-days, a 2.75-day critical path on two parallel tracks. **Tier 2** is
built only if Tier 1 is green at the October 31 checkpoint. The cut line is fixed before
implementation starts.

**Tier 1 — committed minimum end-to-end demo**

The journey stays whole: goal or finances → profile → Today/Safety/Freedom → options → scenario
comparison → action plan → progress.

| ID  | Item                                                                                                                                                                                     | Track | Effort | Depends on       | Risk   |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------ | ---------------- | ------ |
| B0  | Contracts first: every §4 Zod schema and TypeScript type, selector signatures with stubs that return `blocked`, the Jordan golden values file, and the golden-journey `data-testid` list | E     | 0.25 d | —                | Low    |
| B1  | Jordan seed ledger + golden-value tests (§2.2, §2.3)                                                                                                                                     | E     | 0.25 d | B0               | Low    |
| B2  | `profile/goals.ts`, `profile/planning.ts`, `provenance` field, `finance/cashflow.ts` (complete / preliminary / blocked)                                                                  | E     | 0.5 d  | B1               | Low    |
| B3  | `simulateGoals` with allocation accounting + `postPurchase` + fixed scenarios A–D with windows, tradeoffs and limitations                                                                | E     | 0.5 d  | B2               | Low    |
| B4  | `advice/` rules (`deficit`, `info_gap`, `goal_off_target`, `reserve_gap`, `unassigned_room`) + `buildPlan`                                                                               | E     | 0.25 d | B3               | Medium |
| B5  | `AppState` reducer, validated `LocalStateStore`, action lifecycle, progress provenance, clear-data                                                                                       | U     | 0.5 d  | B0               | Medium |
| B6  | `AdvisorShell`: landing with both paths, `QuickNumbersCard` (8 fields), Chat / Picture / Plan, mobile tabs, batch `ReviewCard`; switches from stubs to real selectors once B2 lands      | U     | 1.0 d  | B5; B2 to finish | High   |
| B7  | Scripted advisor mode + golden script; mode badges and fallback notices; existing intake route reused for discovery                                                                      | E     | 0.25 d | B0, B2           | Medium |
| B8  | `ScenarioCompare` (fixed A–D), `PlanChecklist`, progress reporting, "What changed", minimal "How this was calculated"                                                                    | U     | 0.75 d | B3, B4, B6       | Medium |
| B9a | Write the golden-journey Playwright spec against the B0 `data-testid` list (desktop + 375 px, no API key)                                                                                | E     | 0.25 d | B0, B7           | Low    |
| B9b | Run B9a against the integrated app, fix, retire old route specs                                                                                                                          | E     | 0.25 d | B8, B9a          | Low    |

**Tracks and file ownership.** Two Claude Code sessions, each in its own worktree from the
application branch; only the owning track edits its files; contract changes after B0 need a B0
amendment reviewed by both tracks.

- **Track E (engine, AI, tests):** `src/lib/finance`, `src/lib/profile`, `src/lib/advice`,
  `src/lib/advisor`, `src/app/api`, `tests/`.
- **Track U (UI, state):** `src/lib/state`, `src/components`, `src/app` pages (not `api`).

**Schedule (developer-day offsets from October 30 morning)**

| Track | Steps and offsets                                                                                           | Finishes |
| ----- | ----------------------------------------------------------------------------------------------------------- | -------- |
| E     | B0 0–0.25 · B1 0.25–0.5 · B2 0.5–1.0 · B3 1.0–1.5 · B4 1.5–1.75 · B7 1.75–2.0 · B9a 2.0–2.25 · B9b 2.5–2.75 | 2.75     |
| U     | waits for B0 · B5 0.25–0.75 · B6 0.75–1.75 (real selectors from 1.0) · B8 1.75–2.5                          | 2.5      |

**Critical path:** B0 → B5 → B6 → B8 → B9b = 0.25 + 0.5 + 1.0 + 0.75 + 0.25 = **2.75 days**, leaving
0.25 day before the November 1 evening freeze. The engine chain B0 → B4 (1.75 days) joins it at B8.
The original chain B1 → B2 → B5 → B6 → B8 → B9 was 3.5 days; B0 removes B5's wait on B2, and B9 is
split so writing the spec does not wait for B8.

**What the schedule assumes, unverified:** two sessions running in parallel without file conflicts;
B6 can build layout and flows on B0 stubs for its first quarter-day; estimates hold. If only one
session is available, Tier 1 is 4.75 days sequential and does not fit; the founder must cut scope
before starting (F2).

**Checkpoints:** end of October 30 — B0, B1, B2, B5 done; end of October 31 — B3, B4, B6, B7 done
(Tier 2 go/no-go); November 1 afternoon — B8, B9 done; November 1 evening — freeze and walkthrough.

**Cut line.** Everything below is Tier 2. If Tier 1 is not on schedule at the October 31
checkpoint, Tier 2 is dropped entirely; nothing in Tier 1 is traded for Tier 2.

**Tier 2 — P0-extended, only after the October 31 checkpoint is green**

| ID  | Item                                                                                        | Effort | Depends on |
| --- | ------------------------------------------------------------------------------------------- | ------ | ---------- |
| B10 | `/api/advisor` with typed `intents` (scenario, compare, propose actions) for Gemini mode    | 0.5 d  | B7         |
| B11 | `debt_rate_screen`, `starter_reserve`, `known_commitment` rules with tradeoff scenarios     | 0.25 d | B4         |
| B12 | Scenario sliders (monthly amount, home target, cut duration) using the allocation-editor UI | 0.5 d  | B8         |
| B13 | Local parser handles the golden phrasings (better non-scripted fallback)                    | 0.25 d | B7         |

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

One application branch from `8db1889` (named at kickoff); each track commits in its own worktree and
merges into that branch at each checkpoint; `npm run check` green at every merge. Every acceptance
criterion below lists only inputs that exist in §2.1 or are stated in the criterion.

| Step | Backlog | Target        | Acceptance criteria                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---- | ------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | B0      | Oct 30 AM     | All §4 schemas compile and parse the Jordan golden fixture; stubs return `blocked`; `data-testid` list covers every walkthrough step in §10                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 1    | B1      | Oct 30 AM     | Jordan ledger (all §2.1 inputs) resolves with no conflicts; tests assert $6,200 spending, $2,300 room, $800 unassigned room, $5,000 budget, 2.4 months runway, $30,000 target, $18,000 gap, 0.4 funded months                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 2    | B2      | Oct 30 PM     | `toPlanningInputs` is `ready` for Jordan; removing necessities → cashflow `blocked`; removing travel → cashflow `preliminary`, `roomBeforeMissingCents` $3,000, `roomCents` null; removing the set-aside → `setAsideCents` null; desired lifestyle missing → Freedom `blocked`; the same eight Quick-numbers values via conversation, manual entry and fixture give identical inputs; a goal's saved amount never appears in reserve or investments; no missing field is filled from a fixture                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 3    | B3      | Oct 31 AM     | Scenarios A–D reproduce both §2.3 tables exactly, including final partial contributions, unallocated $1,000 in C and D, post-purchase runway, top-up, room and top-up months; C's travel window is months 1–35 and the sensitivity table reproduces; **conservation**: for every scenario and every month, contributed = Σ allocated + unallocated and each bucket's end = start + allocated (property test over random set-asides, targets and orders); a lever over room in any month returns `invalid` with that month; no set-aside → `blocked`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 3b   | B3      | Oct 31 AM     | `postPurchase` with Jordan and reserve $30,000: retained dining 0% → budget $5,400, target $32,400, top-up $2,400, runway 5.6; 50% → $5,900, $35,400, $5,400, 5.1; 100% → $6,400, $38,400, $8,400, 4.7. A $450 debt payment with treatment `separate` → budget $6,350 at 50%. A debt payment with treatment unknown → `blocked`. Assumptions version appears in the trace                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 4    | B4      | Oct 31 PM     | Jordan yields `info_gap`, `goal_off_target`, `reserve_gap`, `unassigned_room` in that order; output identical across 100 shuffled-ledger runs; no finding text says "should"; C's plan has the six actions in §2.4 S7 with their kinds, months, targets and dependency conditions (2 needs 1 `accepted`; 3 and 5 need the previous contribution `target_reached`), step 6 optional and unselected                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 5    | B5      | Oct 30 PM     | Reload restores state; corrupt, old-schema or identifier-containing storage starts fresh with a notice; stored turns ≤ 12 and redacted; illegal decision transitions rejected; a contribution report creates a `user_reported_change` fact; clear-data empties storage; **action lifecycle (Scenario C fixture):** (a) _in sequence_ — after accepting actions 1–5, action 1 is progress `not_started`, readiness `ready`; a start report makes it `active_reported`; a $2,000 report on action 2 is accepted while action 1 is `not_started` or `active_reported`, with `aheadOfPlan` false, and makes action 2 `active_reported`; action 3 is `waiting` until reported contributions bring emergency cash to $30,000, then action 2 is `target_reached_reported` / group `done` and action 3 is `ready`. (b) _out of sequence_ — with emergency cash $14,000, a report bringing the home fund to $60,000 is recorded with `aheadOfPlan` true; action 3 shows progress `target_reached_reported`, readiness `waiting`, group `waiting`, badge "ahead of plan"; `dependencySatisfied(5 → 3 target_reached)` is false and action 5 is `waiting`; action 2 is unchanged (`active_reported`). (c) _downstream readiness_ — then bringing emergency cash to $30,000 makes action 3 `ready`/`done` and action 5 `ready` in the same recompute. (d) _corrected balances_ — correcting emergency cash to $29,000 returns action 2 to `active_reported`, action 3 to `waiting` and action 5 to `waiting`; correcting the home fund to $58,000 while emergency cash is $30,000 returns action 3 to `active_reported` (`next_up`) and action 5 to `waiting`; results are identical whatever order the facts were entered in. (e) a dismissed prerequisite satisfies no condition; `buildPlan` rejects a dependency cycle; reports on `proposed` or `dismissed` actions are rejected; no progress value, label or entry can be `provider_verified` |
| 6    | B6      | Oct 31 PM     | Both entry paths reach the shell; Quick numbers with Jordan's eight values shows golden Today and Safety and "Freedom: needs desired lifestyle"; blank travel shows Today as preliminary; old `/` shell and `/prototype` unreachable from navigation; no horizontal scroll at 375 px                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 7    | B7      | Oct 31 PM     | With no API key the full golden script runs in scripted mode with every bubble labeled; a forced Gemini failure shows a fallback notice and the scripted badge in the same turn; no scripted reply carries the Gemini label                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 8    | B8      | Nov 1 midday  | Compare A–D with tradeoffs, unallocated money and C's cut window; choose C → six proposed actions with reasons, months and dependencies; accept the five required steps; the travel cut shows "Accepted — not started", then "Started · you reported" after the start report; report $2,000 on action 2 → runway 2.8 and reserve $14,000 / $30,000 on every pane, labeled "reported · not verified"; action 3 shows "Waiting — starts when emergency cash reaches $30,000"; each headline figure opens "How this was calculated" with inputs, missing items, assumptions, method and versions                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 9    | B9a/b   | Nov 1 PM      | Golden journey passes on desktop and mobile in CI without a key; full suite green; secrets scan clean                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 10   | Freeze  | Nov 1 evening | Founder walkthrough (§10) passed twice; tag the commit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

**Rules for every step:** no new runtime dependencies; no change to `lib/integrations` behavior; no
live provider calls in tests (existing network guard stays); every figure on screen traceable to an
engine function; the commit message lists the acceptance tests added.

## 9. Independent review plan for Codex and Antigravity

Two reviewers, two checkpoints, different lenses: Codex reviews correctness and boundaries in code;
Antigravity reviews the running experience. Neither merges or deploys; findings go back as PR
comments for Claude Code to fix.

| Checkpoint                | When                     | Codex (code)                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Antigravity (running app)                                                                                                                                                                                                                                                 |
| ------------------------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R1 — Contracts and engine | After step 4 (Oct 31 PM) | Recompute §2.2–§2.3 independently; check conservation tests and unallocated handling; review `simulateGoals` rounding and horizon; check `postPurchase` uses the passed assumptions and blocks on unknown debt treatment; check missing never becomes zero; check rule ordering, debt wording and gap handling (§4.4); check derived action states and dependency conditions let the Scenario C journey complete and never block a report (§4.5); confirm no new dependency | —                                                                                                                                                                                                                                                                         |
| R2 — Integrated journey   | After step 9 (Nov 1 PM)  | AI boundary: model cannot confirm facts, create findings or emit ungrounded figures; guards unchanged; storage validation and redaction; provenance cannot reach `provider_verified`; mode labels truthful                                                                                                                                                                                                                                                                  | Run the golden journey on desktop and 375 px with and without a key; try both entry paths, blank Quick-numbers fields, corrections, a refused lever, reload mid-flow, clear-data; record any figure that differs between panes and any label that overstates verification |

**Each reviewer returns:** findings ranked by severity with a reproduction, the commit reviewed, and
an explicit "no blocking issues" when none. Blocking = wrong figure, money not conserved, unconfirmed
fact used as confirmed, missing value filled silently, reported progress shown as verified, scripted
reply labeled as AI, journey cannot complete, or a privacy guard bypassed.

**Out of scope for both:** PR #36, attester work, deployment configuration.

## 10. November 2 demo readiness criteria and founder walkthrough

The demo is ready when every box below is ticked on the frozen commit, once with Gemini and once
with no API key.

**Readiness criteria**

- [ ] CI green on the frozen commit: lint, types, unit (including conservation tests), build, golden
      Playwright journey (desktop + mobile, no key), secrets scan
- [ ] §2.2 and §2.3 golden values appear exactly in chat cards, Picture and Plan
- [ ] No fact or goal is used as confirmed without a confirm action (checked in the audit log)
- [ ] No missing input is shown as zero or filled with a default; preliminary and blocked results
      name what is missing
- [ ] Every headline figure opens "How this was calculated" with inputs, assumptions, method and
      versions
- [ ] Every advisor bubble shows its mode; a fallback is announced with its reason
- [ ] Reported progress reads "reported · not verified"; no text claims a transfer or verification
- [ ] Plan dependencies never block a report; "Accepted — not started", "Started · you reported" and
      "Waiting" are visibly different
- [ ] Reload restores the session; "Clear everything" empties it
- [ ] Fictional-data label on every screen; no money-movement language except "reported" and
      "simulated"
- [ ] Codex and Antigravity R2 reviews closed with no blocking findings
- [ ] Founder walkthrough passed twice in under 3 minutes

**Founder walkthrough (golden path)**

1. Open the app, tick the fictional-data box, choose "Start with a goal". Note the mode badge.
2. Type: "We'd love to buy a home in about three years. We've saved $15k toward it." → Home goal
   proposed.
3. Give income $8,500, necessities $4,000 including $2,200 rent, other bills $500 (the car payment),
   meals out $1,000 and travel $700 in one or two messages → one review card → Looks right. Today
   shows $6,200 out and $2,300 room.
4. Give emergency cash $12,000, investments $90,000, desired lifestyle $100,000 a year, the car loan
   ($18,000, payment already in the $500), and "we can set aside $1,500 a month" → Safety shows 2.4
   months; Freedom 0.4 of 12; Today shows $800 unassigned. Open "How this was calculated" on runway.
5. Give home target $60,000 and owner cost $3,100 → the advisor says home cash is ready in month 42,
   6 months after the target, and asks for the car-loan rate.
6. Correct one value in words ("actually necessities are $4,200") → pending change, confirm, every
   pane updates (spending $6,400, room $2,100); then correct back.
7. Open Compare → A–D with tradeoffs; note B's 2.0-month safety net, the lower room after purchase,
   and C's and D's $1,000 left unassigned; open C's cut window and sensitivity table; pick C.
8. Review the six proposed actions; accept the five required ones and leave the optional sixth
   unselected; note the cut ends in month 35, home funding waits for the reserve target and the
   top-up waits for the home target. The travel cut shows "Accepted — not started".
9. Tap "I've started" on the travel cut → "Started · you reported". Report "$2,000 to emergency
   savings" on the reserve action → runway 2.8, reserve $14,000 / $30,000, "reported · not
   verified", "What changed" card; home funding still shows "Waiting — starts when emergency cash
   reaches $30,000".
10. Reload the page → everything is still there.
11. Choose "Clear everything", then "Start with my numbers": enter the eight Quick numbers but leave
    travel blank → Today is preliminary ("room before travel $3,000"); add travel $700 → same Today
    and Safety values as step 4; Freedom asks for the desired lifestyle.
12. Repeat steps 2–5 with no API key (scripted mode) and confirm every bubble is labeled scripted.

**Founder feedback format:** step number, what you expected, what you saw, screenshot.
