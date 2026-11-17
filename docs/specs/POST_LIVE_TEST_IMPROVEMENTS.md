# Post-live-test improvements: implementation specification

Status: **approved by the founder (2026-11-15) with decisions D1–D4 as recommended.** P1a was implemented in PR #55 and P2 in PR #56 (both merged; see section 8). P3 was implemented in PR #57 (merged; see section 9). P1b is implemented in PR #58; see section 10.
Baseline: `main` at `6540a5c`. Findings: PR #54 (`docs/CONVERSATION_EVAL.md`, "Private live preview, manual journeys").

The architecture stays as it is:

- Gemini proposes notes and writes prose.
- The app's own deterministic code judges every amount (`money-meaning.ts`), drafts every action card (`requests.ts`), computes every figure (the engine, through `engine-context.ts`) and bounds every sentence (`grounding.ts`).
- The person confirms every fact, goal and action.

Each fix below adds a deterministic check or line in an existing place. None adds a new layer, dependency, agent or provider-schema field.

## 1. Where each defect comes from (traced through the code)

| Defect                                                              | Path                                                                                                          | Root cause                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| "$20,000 saved" (a home fund) proposed as emergency cash            | Gemini proposes the fact → `gemini.ts` `proposedFact` → `money-meaning.ts` `factProblem`                      | `factProblem` rejects the wrong bucket only between **emergency and investments** (`wrong_bucket`, line ~428). With no bucket words at all, the amount is accepted. Home has no bucket. The rule fails open.                                                                         |
| "$4,000 a month in total" proposed as necessities                   | same path                                                                                                     | `factProblem` checks period and tax basis for `monthly…` fields, but not role. No rule says a total isn't a part.                                                                                                                                                                    |
| A corrected pending note stays listed                               | `chat-pane.tsx` dispatches `proposeFacts` → `reducer.ts` → `facts.ts` `proposeFact`                           | Proposing only adds. Nothing withdraws a provisional note that the person later contradicts. The resolver (rule 4) then treats two different provisional values as a blocking conflict, or, as here, keeps the stale one when no replacement was proposed (home isn't a fact field). |
| "Cannot calculate a specific month" while the screen shows month 48 | `modelContext` is built from the state **before** this turn                                                   | The person supplied the $1,500 in the same message as the question. The model's context really had no planned savings, but once the new note was added the UI showed a preliminary result. The model's answer and the screen disagree by design today.                               |
| No answer to "How long until the reserve is full?"                  | same                                                                                                          | Same as above: the $1,000 arrived in the same message.                                                                                                                                                                                                                               |
| A/B tradeoff explained with no figures                              | `advisorContext.options` was present                                                                          | The prompt tells the model to describe sizes qualitatively, so it rarely quotes figures. There is no deterministic answer line except `runwayLine` (overview only).                                                                                                                  |
| Home saved amount, rent and housing cost need _Edit goal details_   | Gemini goal schema: `{kind,name,target,evidence,estimated}`                                                   | The provider schema has no home-detail fields, and adding any is risky: the schema sits at Google's complexity limit (see GEMINI_INTAKE.md). No local parser fills `goal.savedCents` or `goal.home.*`.                                                                               |
| "Not calculation inputs yet" next to preliminary figures            | `response-selection.ts` `pendingAcknowledgement` and `currentFinancesReply`; `modelContext.calculations.note` | The resolver deliberately uses a single provisional value for **preliminary** results (`resolve.ts` rule 4), and the UI labels them. The copy predates that rule and is now false.                                                                                                   |

## 2. Changes, by priority

### P1. Accurate categorization (fail closed)

**1a. Role checks in `factProblem`** (`src/lib/intake/money-meaning.ts`, reusing `bucket-words.ts`):

- **Home bucket words:** add `home: /home|house|down.?payment|deposit|mortgage/i` to the shared bucket words.
- **Emergency cash:** `emergencySavingsCents` needs explicit emergency words in its own clause (the shared `BUCKET_WORDS.emergency`, plus the plural "emergencies"), or must be the lone amount answering the emergency-cash question. With home or investment words and no emergency words it is `wrong_bucket` and dropped without a question, because the person already said what the money is for. With no bucket words at all it is `unclear_bucket`, and the person is asked. (**Decision D1.**)
- **Investments:** `eligibleInvestmentsCents` keeps today's rule. It also rejects a clause with home words (earmarked money is excluded by definition).
- **Totals as components:** `monthlyEssentialsCents`, `monthlyCommittedCents`, `monthlyDiningEntertainmentCents` and `monthlyDiscretionaryTravelCents` are rejected with a new problem, `total_not_component`, when their clause has total words (`in total|altogether|all in|overall|everything|total`) and no category words.
- **Clarifying questions:** both new problems are added to `ASK_ABOUT`, so `clarifyingQuestion` asks one question using the person's own words:
  - "Is the $20,000 you mentioned set aside for emergencies, for the home, or something else?"
  - "Is $4,000 a month all of your spending, or only necessities? I need necessities, other required bills, meals out and fun, and travel separately."
- No total-spending field is added. The engine needs the breakdown, so the app asks for it.

**1b. Withdraw contradicted pending notes** (`src/lib/advisor/turn.ts` on the server, a new reducer action `withdrawFacts`, `chat-pane.tsx`):

- **Same field:** a new proposal for a field that already has a **provisional** note from an earlier turn replaces it. The old note becomes `superseded`, and the card says "replaces $X".
- **Contradiction:** for each provisional note whose amount appears again in the current message, `factProblem` is re-run against the current message. If it now returns `wrong_bucket`, `unclear_bucket` or `total_not_component`, the note is withdrawn. The reply begins with a fixed line, for example "I removed the earlier note 'emergency cash: $20,000' because you said that money is for the home."
- **Limits:**
  - Never touches a **confirmed** fact. Confirmed values change only by confirming a replacement, as today.
  - Evidence is preserved, because superseded and withdrawn facts stay in the ledger.
  - Nothing new is recorded without the existing _Looks right_ click. (**Decision D2.**)

### P2. Explain deterministic results

**2a. Deterministic answer lines** (`src/lib/intake/response-selection.ts`, next to `runwayLine`):

- **Questions recognized:** a small, fixed set, detected by pattern in the person's message, never by the model:

| Question                                              | Engine figure used                                                              |
| ----------------------------------------------------- | ------------------------------------------------------------------------------- |
| How long until the emergency fund or reserve is full? | `options.emergency`: the chosen or planned option's `targetReachedInMonths`     |
| When will home cash be ready? / How late or early?    | `options.home`: `homeCashReadyMonth`, `monthsVsTarget` (current path)           |
| Option A vs B                                         | `options.home` rows: home month, reserve month, months covered after purchase   |
| How many months does our emergency cash cover?        | `safety.monthsCovered`, `reserveTargetCents`, `stillNeededCents`                |
| What can our investments cover?                       | `freedom.lifestyleCoverageMonthsPerYear`, plus the illustrative withdrawal rate |
| How much can we save each month?                      | `today.availableToSaveCents`, `notYetAllocatedCents`                            |

- **How the line is built:**
  - Fixed templates fill in only figures from `AdvisorContext`, so grounding passes by construction.
  - Each line states its basis: "from your confirmed numbers" or "preliminary, using notes you haven't confirmed".
  - When the section or option has status `needs`, the line names what is missing from its `missing` list instead of giving a figure, for example "I can't calculate that yet: I need your planned monthly savings."
- **Where it goes:** the line is added to the reply as a non-trimmable part (the same mechanism as `runwayLine`), in Gemini and local modes.
- **No contradictions:** when an answer line is present, model sentences that claim inability ("can't calculate", "cannot determine", "not able to tell") are dropped. This is a new `ProseAdjustment`, applied in `boundProse`.
- **The model never computes:** the prompt rule "never compute" is unchanged.

**2b. Same-turn notes count as preliminary** (`src/lib/advisor/turn.ts`):

- After Gemini or the local parser proposes this turn's facts, the answer line is computed from the context **rebuilt with those notes added as provisional**. This is exactly what the UI will show a moment later, labelled preliminary.
- The server already rebuilds the context from the wire state (`contextFromWire`). This adds this turn's proposals to the ledger copy before rebuilding. The browser state is not changed. (**Decision D3.**)
- **The model's own context:** the pre-call `modelContext.calculations` block (confirmed only) is renamed `confirmedOnlyCalculations`. Its note is changed to say that `advisorContext` may be preliminary, so the two don't conflict.

**Investigation result:** the limitation comes from **orchestration**, not missing engine data. The context lacked same-turn inputs, and no deterministic line restates results. Only the inability-sentence rule and the renamed note touch prompt or grounding.

### P3. Home-goal details through conversation

**Local, deterministic extraction** (new function `homeGoalDetails(message, context)` in `src/lib/advisor/requests.ts`, using `money-meaning.ts` expressions):

- **When it runs:** only when there is **exactly one** active home goal (provisional or confirmed). With none or several, nothing is proposed. If amounts with home words appear, the reply asks which goal they belong to.
- **Fields it can propose:**

| Goal field                 | Needs, in the amount's own clause                                                                                           |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `savedCents`               | home words, a balance (not a flow), and a saved or have verb ("saved toward the home", "have $20,000 for the down payment") |
| `home.currentHousingCents` | rent words and a monthly period ("rent is $2,000 a month")                                                                  |
| `home.ownerHousingCents`   | after-purchase words ("after buying", "once we own") and a monthly period; always marked as an estimate                     |
| `targetCents`              | already covered by the goal's `target`                                                                                      |

- **Not extracted:** `targetMonth`. "In about three years" would need inferring a date, which is excluded (**Decision D4**). The person still sets the month in _Edit goal details_.
- **How it reaches the goal:**
  - The details become a goal proposal with the goal's own id. This means adding optional `savedCents` and `home` to `proposedGoalSchema` in `advisor/contracts.ts`, so the advisor turn contract changes, not the provider schema.
  - The browser dispatches the existing `upsertGoal`. That already holds a change to a **confirmed** goal as a revision until the person confirms it, so confirmed values are never overwritten without review.
- **Display:** the notes list shows "Home goal: saved $20,000 · rent $2,000/mo · housing after purchase $2,600/mo (estimate)" with _Looks right_ or _Not right_.
- **Consistency:** chat and _Edit goal details_ write the same `Goal` fields through the same reducer, so the plan, comparisons and goal panel read one source.

### Cross-cutting: confirmed and preliminary

- **Notes acknowledgement:** "They are not calculation inputs yet" becomes "Until you confirm them, they're used only in figures marked preliminary."
- **Overview reply:** the same correction in `currentFinancesReply`.
- **Answer lines:** every answer line states its basis (2a).
- **Recommendations:** the plan's recommendations stay as they are. Option rows already show "Preliminary — these comparisons use unconfirmed or estimated numbers."
- **The four kinds of information, documented in `FINANCIAL_RULES.md`:**
  - confirmed facts;
  - unconfirmed or estimated notes, which are used only in preliminary figures;
  - preliminary scenarios;
  - recommendations, where a plan step can be accepted only from confirmed inputs. This is unchanged and needs to be verified in PR 4.

## 3. Lower-priority UX findings (documented, not fixed now)

1. The chat header shows "Scripted demo advisor" in Gemini mode. The opener bubble is hard-coded `ModeBadge mode="scripted"` in `chat-pane.tsx`.
2. "Still missing" lists in the opener repeat items.
3. Replies end with two questions: the model's question plus the app's clarification.
4. A report card stays on screen after the next message.
5. An unnamed contribution produces a card when exactly one step is accepted ("I moved $700 yesterday"). This is by design today; it should be decided whether to ask first.

## 4. Tests (mocked Gemini, fictional data, no live calls)

New conversations in `src/test/eval/conversations.ts`, played in both modes through the real route and reducer. They also go into the baseline.

| #   | Conversation                                                                                                           | Must hold                                                                                                                                                            |
| --- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `home-fund-not-emergency` (the live message, plus "$20,000 for the down payment" and "$20,000 saved")                  | No emergency-cash note. A bucket question when unclear. A home `savedCents` proposal when a home goal exists.                                                        |
| 2   | `total-spending-not-essentials` ("about $4,000 a month in total", plus a mixed message with a total and one component) | No necessities note. One breakdown question. The component in the same message is still noted.                                                                       |
| 3   | `correction-withdraws-pending` (the live A turns 1–2; also correcting by restating a value for the same field)         | Exactly one pending note per field, the "removed earlier note" line shown, the confirmed value untouched.                                                            |
| 4   | `explain-reserve-months`, `explain-home-month`, `explain-a-vs-b`, `explain-coverage`                                   | The reply contains the engine figure from the context (14 months, month 48, 27 vs 48, 0.6) and its basis. A model sentence saying "cannot calculate" is dropped.     |
| 5   | `explain-unavailable` (asking before the needed inputs exist)                                                          | No figure, and the missing inputs named.                                                                                                                             |
| 6   | `home-details-chat-equals-form`                                                                                        | Chat-proposed and form-entered details produce identical `Goal` objects and identical comparison rows. With a confirmed goal, the chat proposal waits as a revision. |
| 7   | Extended `pr53-review-regressions`-style tests                                                                         | No fact, goal, revision or action changes without the confirming dispatch. A withdrawal never touches confirmed facts.                                               |
| 8   | Whole existing suite                                                                                                   | All existing guided journeys, financial-safety and grounding tests still pass. The baseline diff is reviewed.                                                        |

The live A, B and C journeys from PR #54 are replayed as mocked journeys, with the same messages and Gemini replies recorded in the shape the live model gave.

## 5. Recommended PR sequence

Each PR is small, has its own tests, gets Codex review for financial correctness and security, and is not merged without founder approval.

1. **PR 1, P1a categorization** (`money-meaning.ts`, `bucket-words.ts`, conversations 1–2). Small and self-contained, with the highest trust impact.
2. **PR 2, P1b withdrawing pending notes** (`turn.ts`, reducer `withdrawFacts`, `chat-pane.tsx`, conversation 3, regression 7). Codex review.
3. **PR 3, P2 answer lines and same-turn preliminary context, plus the copy fixes** (`response-selection.ts`, `turn.ts`, `grounding.ts`, `gemini.ts` note text, conversations 4–5). Codex review; Antigravity review of the wording is optional.
4. **PR 4, P3 home details from chat** (`requests.ts`, `advisor/contracts.ts`, `chat-pane.tsx` notes display, conversation 6). Codex review; Antigravity review of the notes display.
5. **Docs** (`FINANCIAL_RULES.md`, `CONVERSATION_EVAL.md`, `DECISIONS.md`) update with each PR.

**Live re-test:** optional, after PR 4, with separate approval. It would replay A, B and C on a private preview with about 20 calls.

## 6. Decisions needing approval

|     | Decision                                                                                                     | Recommendation                                                                            | Alternative                                                                                                |
| --- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| D1  | Emergency cash needs explicit emergency words in its own clause                                              | **Yes (fail closed).** Costs an occasional extra question.                                | Reject only when home or investment words are present (fails open on "$20,000 saved")                      |
| D2  | Contradicted or replaced **pending** notes are withdrawn automatically, with a visible line                  | **Yes.** Pending notes are proposals, not records, and confirmed facts are never touched. | Keep them and add a "may be outdated" badge (the person still drops them by hand)                          |
| D3  | Answer lines may use this turn's pending notes, labelled preliminary                                         | **Yes**, matching what the screen shows a moment later                                    | Use confirmed figures only (the answer and the screen keep disagreeing)                                    |
| D4  | Home details from chat through a **local parser**, with no provider-schema change; target month stays manual | **Yes.** No 400 risk and no date inference.                                               | Add fields to the Gemini goal schema (risks the complexity limit; the model's reading is less predictable) |
| D5  | Which UX findings (section 3) to schedule afterwards                                                         | Header label (1) and stale card (4) first: tiny and trust-related                         | Defer all                                                                                                  |

## 7. Risks and exclusions

- **Recall drops:** D1 and the total-words rule will sometimes ask when a person meant emergency cash or a category. This is intended, and the eval baseline will show the clarification count.
- **Fixed question set:** answer lines cover only the listed questions. Anything else keeps today's model prose plus grounding. Patterns stay narrow on purpose.
- **Contract change:** P3 changes the advisor turn contract (`proposedGoalSchema`), which needs updates to `schema-alignment` and state-wire tests.
- **Excluded:**
  - changes to engine formulas, Today, Safety or Freedom, scenarios, contribution atomicity, the provider schema, call caps or deployment;
  - total-spending or new goal fields;
  - target-month inference;
  - fixing section 3;
  - live calls without approval.

## 8. Implementation notes: P2 (PR #56)

P2 shipped before P1b, at the founder's request. Where the code differs from section 2:

- **The engine view gains each option row's basis** (`basis` on home and emergency rows, from the row's `inputsBasis`), so an answer line can say "preliminary" exactly when the Plan view does. No provider-schema change.
- **Same-turn notes (2b, D3):** `contextAfterTurn` in `advisor/turn.ts` replays this turn's proposals through the chat's own bridge (`proposalsFrom`) and reducer on a server-side copy of the wire state, and applies a `try_amount` as the typed option, as the shell does. Nothing is stored or confirmed.
- **A monthly amount named in a timeline question** ("…full at $700 a month?") is tried as an option by the local request parser, as "what if we saved…" already was, so the answer and the Plan view show the same timeline. Statements ("We save $700 a month.") stay notes.
- **The contradiction rule is slightly wider than "can't calculate":** when the app gives an answer line, a model sentence that gives its own duration ("about a year") is also dropped (adjustment `contradicts_answer`).
  The same check applies to the model's follow-up question, which is replaced by the app's own question when it contradicts the answer (Codex PR #56 P2).
- **A correction beside a confirmed value:** the confirmed figure stays in use until the note is confirmed, in the views and in the answer, and the answer adds "New notes from this message aren't included until you confirm them."
- **Local mode:** a supported question about the home ("When can we buy the house?") is no longer read by the scripted opener as a new home goal. Exact scripted journey steps are unchanged.
- **Consistency check:** the evaluation harness now fails a turn critically (`answer_mismatch`) if an answer line differs from the one built from what the views show after the turn.

## 9. Implementation notes: P3 (PR #57)

Where the code differs from the P3 text:

- **No contract change was needed.** `proposedGoalSchema` already had optional `savedCents`, `currentHousingCents` and `ownerHousingCents` (the scripted home journey uses them). The provider schema is unchanged.
- **Location:** `homeGoalDetails` is in its own module, `src/lib/advisor/home-details.ts`, rather than `requests.ts`. It runs in `advisor/turn.ts` for the local and Gemini paths; scripted journey steps are unchanged.
- **The one home goal** may also be one proposed in the same message ("We want to buy a house. We've saved $20,000 toward the down payment."). Discarded goals don't count. With several home goals, or with home money or an owner cost but no home goal, nothing is assigned and the reply asks which goal. Rent alone, an ordinary expense, is never asked about.
- **One amount, one meaning:** an amount used as a home detail is not also a fact. For example, "our rent is $2,000 a month" proposed by the model as necessities is dropped.
- **Periods:** rent or an owner cost with no period, or with another period, is asked about ("Is the $2,000 rent per month?"), never converted. Two amounts for one detail: neither is used, and the person is asked.
- **Several details over several turns on a confirmed goal** are laid over the pending change, not the confirmed goal, so an earlier unconfirmed detail is never lost. `proposalsFrom` takes the pending revisions.
- **Stale revisions:** _Edit goal details_ is refused, with a notice, while a change from Chat is waiting for review. A confirmed revision can therefore never overwrite a newer form edit.
- **Estimates:** a goal has no per-field estimate flag. The after-purchase cost is the person's estimate by definition, and is always shown as "(estimate)", as the form already labels it.
- **Not extracted:** the target month (D4), and, in the local fallback, a target amount ("need $60,000 for the down payment"). Gemini's goal `target` still provides the target, and the form is unchanged.
- **A pre-existing defect fixed because it broke this journey intermittently:** a goal proposed in conversation kept the server's random UUID as its id. A UUID with nine or more digits across its dashes is refused as a possible account number by the advisor-state check, so the browser silently stopped sending the engine view for the rest of the session (no answer lines, no request validation against the plan). `proposalsFrom` now re-issues a letters-only id for a new goal whose id is not a safe opaque reference, as it already did for facts. Fixed ids such as the scripted `goal:home` are kept.
- **Codex review of `8bd6334` (four P2 findings, fixed on this branch):**
  1. *Price read as savings.* Any "have" plus a home word counted, so "We have found a house priced at $400,000" became $400,000 saved (home cash ready in month 0). A balance now needs the amount's own words to say it is saved or held, and price, value and target words exclude it.
  2. *Contribution replaced the balance.* "Set aside" was not a contribution verb, so "$500 for the down payment this month" replaced $15,000. Money moved in a window or per period is never the saved total: the person is asked for the total, unless the turn already offers the existing report card for that amount (no second contribution mechanism).
  3. *Emergency money read as home savings.* The home check ignored negation and only caught "house emergency fund". It now reuses the intake's negation-aware designation (`designates` in `money-meaning.ts`); an emergency designation wins in either order, and "rather than" / "instead of" count as negation everywhere.
  4. *A delayed reply overwrote a newer form edit.* The chat merged the reply into the records captured when the message was sent. It now merges into the current records (only the proposed fields change), and fails closed, asking the person to say it again, when the same field changed meanwhile (`staleGoalIds`).

## 10. Implementation notes: P1b (PR #58)

Where the code differs from section 2 (P1b):

- **Withdrawal is server-decided, browser-applied.** `withCorrections` (`src/lib/advisor/corrections.ts`) re-runs `factProblem` on pending notes whose amount reappears and returns `withdrawals` (ids and reasons) in the advisor turn (an optional field of the advisor turn contract; the Gemini provider schema is unchanged). The browser's new `withdrawFacts` action applies them only to notes still pending. A withdrawn note is `discarded` with a `withdrawnBecause` reason rather than a new status, so every existing status filter already excludes it.
- **Superseding is in the reducer.** `proposeFacts` replaces earlier pending notes for the same field; this also covers the confirmed-to-pending case unchanged (the confirmed value stays until "Looks right").
- **`unclear_bucket` withdraws only with correction words.** Repeating an amount without its bucket words ("We have $12,000") is not evidence that it is not for emergencies; "Sorry, that $12,000 isn't for emergencies" is.
- **Short corrections need context.** PR #55 refuses a bare amount as emergency cash, so "Actually, it's $15,000" is accepted only when the previous message noted exactly one amount (`correctionTarget` in `money-meaning.ts`, the same pattern as the existing `correctsTakeHome`). It inherits that field's monthly period and take-home basis; it is never converted.
- **Two additions beyond section 2:** an "also/another/in addition" amount is asked about instead of replacing the earlier one (replacing would lose money, summing would compute), and a value typed in the form replaces a pending chat note for its field (otherwise the card would offer the older note as a change to the person's own typed value).
- **Stale replies** extend PR #57's rule to facts (`staleFactFields`, `replyActions` in `advisor-bridge.ts`), shared by the chat and the evaluation harness.
