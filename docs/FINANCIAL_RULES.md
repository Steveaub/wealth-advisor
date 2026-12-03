# Financial Models & Rules — v0.1

**Purpose:** Precise initial definitions for a trustworthy deterministic calculator. This is an engineering specification, not a financial recommendation.

## A. Freedom metric: recurring annual lifestyle funding

Inputs:
- `A` = annual desired lifestyle spending in USD (positive; chosen by user)
- `P` = **eligible** investment portfolio value in USD (nonnegative; model excludes emergency fund and assets the user cannot readily draw from on the planning horizon)
- `r` = modeled annual withdrawal-rate assumption (positive, default 0.04 *for demonstration*, not a guarantee)

Formulas:
- `modeled_annual_portfolio_funding = P × r`
- `monthly_target_spending = A / 12`
- `funded_months_per_year = (P × r) / (A / 12)` (show 0–12 months progress toward full target, but retain uncapped figure for scenarios)
- `target_portfolio = A / r`
- `funding_gap = max(0, target_portfolio − P)`

Illustrative test: `A=$100,000; r=0.04`. Portfolio `$416,666.67` → funded months/year approximately `2.0`. Portfolio `$2,500,000` → `12.0`. Clarify that '2 funded months' is NOT 'only 2 months until the portfolio is depleted.'

Model must surface taxes, withdrawal horizon, inflation, market risk, sequence-of-returns risk, and account access as limits. The commonly cited 4% guideline is not a promise of indefinite principal preservation or universal safety.

## B. Emergency-fund runway (distinct)

Inputs:
- `E`: monthly essential spending, >0
- `D`: monthly discretionary dining+entertainment, ≥0
- `T`: monthly discretionary travel, ≥0
- `C`: other committed monthly non-discretionary costs, ≥0, not included in E
- `q`: retained fraction of dining+entertainment, default demo 0.5, range 0 to 1
- `L`: accessible designated emergency liquid savings, ≥0
- `m`: personalized emergency-fund target months, configurable, generally explored over ~3 to 12
- `B`: required monthly debt payments **not already included** in `E` or `C`, ≥0 (formula 2026-10-28.1)

Formulas:
- `monthly_emergency_budget = E + C + B + q × D`. If a debt payment is reported but it is unknown whether it is already in `E` or `C`, ask; do not calculate runway on a guess. "Included" or "separate" is accepted only from a plain statement that links that payment to the bills, whoever proposed it (`src/lib/intake/debt-treatment.ts`): "that payment is already included in the $500 of other bills", "we pay $350 a month, which is already part of the $600 in bills", "our bills do not include the loan payment". The payment must be named as a debt payment, or be an amount the person gave as one. These establish nothing, and the person is asked: another bill included in the bills, a quote that only names the loan ("the $500 payment is that loan"), "plus $500" alongside necessities, a question, an uncertain sentence, or two statements that disagree. An unsupported "included" would drop the payment from the budget and overstate runway. Exclude discretionary travel `T` from default emergency budget; **do not** exclude work-critical or medical travel that belongs in essential/committed.
- `emergency_runway_months = L / monthly_emergency_budget`
- `emergency_reserve_target = m × monthly_emergency_budget`
- `emergency_shortfall = max(0, emergency_reserve_target − L)`
- Refill duration from steady surplus `s>0`: `ceil(shortfall / s)` months, as a simplified projection ignoring interest/inflation/new emergencies. If `s≤0`, show 'not currently refillable' rather than infinity/NaN.

Example: Essentials $4,000; committed $500; dining+entertainment $1,000; emergency cash $30,000; q=0.5; m=6 → monthly emergency budget $5,000; runway 6 months; target $30,000. Travel $700 is excluded only if discretionary.

Reading inputs from conversation (`src/lib/intake/money-meaning.ts`, `factProblem`). These rules keep the formula inputs honest; they do not change the formulas:
- `L` is designated money only. A balance becomes emergency cash only when its own clause names it ("emergency", "reserve", "rainy day", "cushion", "safety", "for emergencies"), or when it is the lone amount answering the emergency-cash question. Unnamed savings ("$20,000 saved") are asked about, never assumed.
- Money earmarked for a home ("home", "house", "down payment", "mortgage") is never `L` and never `P`, whichever account holds it ("$20,000 in investments earmarked for a home"). Only "home" or "house" directly naming an emergency fund ("house emergency fund") is emergency money. A negated mention ("not emergency savings") never counts as naming a bucket.
- `P` (eligible investments) is designated money too: a balance is an investment only when its own clause names it ("invested", "portfolio", "brokerage", "retirement", "401(k)", "IRA") or it is the lone amount answering a question about investments. Unnamed savings ("$20,000 saved") are asked about ("emergency savings, investments, home savings, or something else?"), never assumed to be `P`.
- One amount, one category (Codex technical audit, P1). Each monthly category (`E`, `C`, `D`, `T` and monthly savings) needs its own words in the amount's clause, or the amount must be the lone answer to a question about that category: "Our groceries are $800 a month" is `E` only, never `C`, `D` or savings. One amount said for several categories together ("groceries and eating out come to $800") is none of them. One occurrence of an amount never becomes two additive notes, whoever proposed them (`oneFieldPerAmount`); separate equal amounts ("groceries are $800 and the electricity bill is $800") stay separate. A short correction of the amount just noted keeps its field only when it names no category: "Actually, $9,000 a month" corrects the income just given, but "Actually, groceries are $800 a month" never does (it is judged by its own words, and nothing is inherited).
- The person's own category wins (Codex PR #62 review). Only the question sentences of the advisor's last turn count as the question being answered: a category named in its other sentences ("Your necessities are already on record. How much would you like to set aside each month?") is never inherited. A lone answer inherits the asked category only when its own clause names no other monthly category: "Our electricity bill is $800 a month" is `C`, never `E` or savings, whatever was asked.
- One expense across turns is one note. A monthly amount whose clause points back at an expense ("that same rent bill", "this bill", "the bill I mentioned") that is already on record under another additive category, sharing an expense word with that note's evidence, is not added; the recorded note is kept and the person is asked whether this is a separate expense. Equal amounts alone never count as the same expense: "our electricity bill is $800" after an $800 rent bill is a second expense, and "also", "another" or "separate" always mark a new one.
- A quote covering several equal amounts is matched to the occurrence whose own clause names the proposed category, so "Groceries are $800 a month, and our electricity bill is $800 a month", quoted whole for both notes, gives `E` $800 and `C` $800. When two occurrences both name it, or the occurrences mean different things ("$500 a week" and "$500 a month"), the amount is ambiguous and the person is asked; the first occurrence is never chosen by default.
- `E`, `C`, `D` and `T` are parts. A total ("$4,000 a month in total", "altogether", "overall", "everything") is never taken as one of them unless its clause also names that category as the amount itself. A category listed only as something the total includes ("total household spending is $6,000 a month including rent") does not count. The person is asked for the breakdown instead.

Default values for `r`, `q` and `m` live in one versioned assumption set (`src/lib/finance/assumptions.ts`); a person's confirmed choice overrides the default. See `docs/FINANCIAL_PROFILE.md` for how inputs are resolved from source-aware facts.

## C. Household and income risk

Store income type (salary, variable/commission, seasonal, mixed), earning history, employer/job risk if voluntarily disclosed, other earners, dependents, expected large liabilities. Recommend target reserve using transparent rules and user choice rather than pretending it can estimate precise risk from sparse data. No rigid 3/6/12-month advice without context.

## D. Contribution waterfall (future authorized execution)

- Protect essential bills, account minimums and pending debits before any proposed transfers.
- Address high-cost debt as context-dependent priority, not an inflexible 'any credit balance prohibits investing' rule.
- Use the user-chosen emergency reserve target and show tradeoffs between refill speed and ongoing investments.
- With approved pay-split instructions: allocate to operating, reserves until target, then investments. Payroll deposit splits may require the employer's platform; do not imply the app has direct payroll control.
- No live money movement without regulated/authorized integration, explicit consent, balances/settlement checks, limits and audit trail.

## E. Quality and input handling

- USD money represented in integer cents or tested decimal library; do not do direct floating-point accounting for transfers.
- Rate and ratio calculations separately typed, rounded for display only.
- Validate zero/negative spending, missing accounts, irregular deposits, currency, stale data, liabilities, duplicate accounts, household-owned assets, and restricted accounts.
- Every projection needs an assumptions pane and versioned formula. Mark estimates, self-reports and verified transactions distinctly.

## F. Initial test cases

1. $100k annual spend, $2.5m portfolio, 4% → 12 funded months/year.
2. $100k annual spend, $416,666.67 portfolio, 4% → approx 2 funded months/year.
3. Zero eligible investments → 0 funded months; meaningful gap.
4. Zero spending goal → validation error; never divide by zero.
5. Cash emergency reserve excluded from P even if technically held in an account marked 'investment'.
6. Emergency example in B → $5k monthly budget, 6 months runway.
7. Emergency depleted and surplus zero → do not promise a refill date.
8. Commission-based income drops one month → no automatic distressed-mode label solely from a low deposit.
9. User chooses reduced 12-to-6 month cash target → propose releasing excess cash, never move without authorized policy.
10. Prompted LLM explanation mismatching calculator output → treat deterministic calculator as source and block hallucinated numeric claim.

## G. Explaining results in conversation

The advisor never computes a figure. A small set of questions gets an answer line written by the app (`answerLine` in `src/lib/intake/response-selection.ts`). Each line is a fixed template filled only from the engine view (`AdvisorContext`), so it states exactly what the Plan, Safety, Freedom and Today views show:

| Question | Engine figures |
| --- | --- |
| How long until the emergency fund is full? | The option's monthly amount and months to the reserve target (a monthly amount named in the question is tried as an option first) |
| When can we buy the home? | The named option's home-cash month (option A when none is named) and its distance from the target month; a named option that is missing or not ready is said so, never replaced |
| Reserve first or home first? / Option A vs B | Each option's home-cash month, reserve-full month and months covered after the purchase |
| How many months does our emergency cash cover? | Months covered, hard-month budget, target and amount still needed |
| What can our investments cover? | Lifestyle months per year at the illustrative withdrawal rate, and with a monthly amount added for 12 months (no growth) |
| How much can we save each month? | Available to save, planned savings and the amount not yet allocated |

Four kinds of information, kept distinct in every answer:

- **Confirmed facts:** the only inputs to figures labelled "This uses only numbers you've confirmed."
- **Unconfirmed or estimated notes**, including notes from the same message: used only in figures labelled "This is preliminary: it uses notes you haven't confirmed yet." A note that would change a confirmed value is not used until it is confirmed, and the line says so.
- **Preliminary scenarios:** option rows, labelled as above when their inputs are unconfirmed.
- **Recommendations:** unchanged; a plan step can be accepted only from confirmed inputs.

When an input is missing, the line names it ("It still needs emergency cash, necessities…") and gives no figure. When the app gives an answer line, a model sentence that says the answer cannot be worked out, or gives its own duration, is dropped.

## H. Home-goal details from conversation

`homeGoalDetails` (`src/lib/advisor/home-details.ts`) reads three details for the one home goal, each from its amount's own clause. It never computes or converts:

| Goal field | Read from | Never |
| --- | --- | --- |
| `savedCents` | home words naming the amount itself as already saved or held: a holding verb right before it ("We've saved $20,000", "we have $15,000 for the house"), a saving word right after it ("$15,000 saved"), or a savings noun stated as it ("our down payment savings are $25,000") | a price or value ("a house priced at $400,000"), a wish or target ("need $60,000"), a contribution in a window or per period ("set aside $500 … this month", "$500 a month"; asked about, or left to the existing report card when the turn offers one), money designated for emergencies in either order ("$12,000 in emergency savings rather than a down payment"); a negated home mention ("rather than", "instead of", "not") is no home earmark |
| `home.currentHousingCents` | rent words with a monthly period | an amount without a monthly period (asked about) |
| `home.ownerHousingCents` | after-purchase and housing words with a monthly period; always the person's estimate | converted from a yearly or weekly figure |

Each detail is a goal proposal: a new goal is reviewed with it, and a change to a confirmed goal waits as a pending change until "Looks right". The goal's target month is never inferred from words like "in three years". Home money is never emergency cash (`L`) or eligible investments (`P`); see section B.

A reply is merged into the goal as it is when the reply arrives, not as it was when the message was sent, and only the fields the reply proposes change: an Edit goal details change made while the reply was on its way is kept (Codex PR #57). If the person changed the very field the reply proposes in the meantime, the proposal is left out and the person is asked to say it again.

## I. Corrections and pending notes

Corrections change **pending** notes only. A confirmed value changes only when the person confirms its replacement with "Looks right" (decision D2, `src/lib/advisor/corrections.ts`, `supersedePending` / `withdrawFact` in `src/lib/profile/facts.ts`).

| The person says | What happens to the notes | Reply |
| --- | --- | --- |
| a new value for a field with a pending note ("Our emergency savings are $13,000") | the earlier pending note becomes `superseded` by the new one; only the new note can be confirmed | "I noted $13,000 for emergency cash in place of your earlier note of $12,000." |
| a new value for a field with a confirmed value | a pending change; the confirmed value stays in use until "Looks right", and "Not right" keeps it | "…Your confirmed $12,000 stays in use until you confirm the change." |
| "Actually, it's $15,000" (correction words, one amount, no field named) | treated as the field only when the previous message noted exactly one amount, and then checked by that field's own rules ("$9,000 a month before taxes" is never take-home pay; the person is asked); otherwise the person is asked which amount it replaces | "Which amount from your last message should the $15,000 replace?" |
| the same value again | nothing new is noted | — |
| "also", "another", "in addition" | nothing is noted; the app never sums or chooses | "Is the $3,000 … in place of the $12,000 you mentioned, or in addition to it?" |
| the same pending money described as another bucket, a total, or (with correction words) not for emergencies: the sentence must correct it or point back at it ("Sorry, that $20,000 is for the down payment"), never present it as other money ("Separately, we have $20,000 for the down payment"); an equal amount alone proves nothing | the note is withdrawn: `discarded` with `withdrawnBecause` (`wrong_bucket`, `total_not_component`, `unclear_bucket`) | "I removed the earlier emergency cash note for $20,000 because you said that money is for your home." |
| a value typed in the form | it is confirmed as typed and replaces any pending chat note for that field | — |

Superseded and withdrawn notes stay in the ledger with their evidence; neither is used in any figure. Preliminary figures use the one active pending note; confirmed figures use confirmed values only. Withdrawal reasons come from `factProblem`, never from the model.

A reply is applied to the records as they are when it arrives. If the notes for a field it proposes changed meanwhile (another correction, a form entry, a confirmation or a "Not right"), that proposal is left out; a withdrawal applies only to a note that is still pending. The reply the person sees is then decided from what was actually applied: "Your information changed while I was responding, so I didn’t apply the earlier $15,000 correction. Your newer entry remains in place…", never the server's "I noted…".

## J. Plan steps against current numbers

A proposed plan step that sets money aside (a monthly contribution, or putting a one-time amount toward a target) is accepted only if it is exactly the step the chosen option builds from the person's current confirmed numbers. The check runs at the click, in the reducer, with the same engine run and plan builder as the Plan view (`acceptanceProblem` in `src/lib/state/plan-status.ts`). A step proposed earlier, or by a reply that arrived late, is never accepted just because it once fit; nothing is added and the person is told to choose an option again. Requests for information and spending cuts need no monthly savings and stay acceptable. Accepted steps are never rewritten when numbers change: the Plan view flags them for review instead.

An advisor reply is checked against the numbers its message was sent from. If the person's numbers changed while it was on its way and the option it chose would now build a different plan (different amounts, months or targets, or no plan at all), nothing is proposed, no replace card is shown, and the reply the person sees says so: "Your numbers changed while the advisor was replying, so … was not added to your plan." Plan then shows the options from current numbers. The choice is never rebuilt from the new numbers and attributed to the person. Requests that only move the view still apply.

## K. One current path across Chat, Picture and Plan

The current path funds emergency cash first, then every ready goal in priority order (1 first, ties by id): `currentPathGoals` in `src/lib/finance/snapshot.ts`, used by Picture's timeline and by the home comparison. Home option A ("Current path: reserve, then home") funds only emergency cash and the home. When another goal comes before the home, option A is withheld (`unavailable`, reason `goal_order`) and cannot be chosen. Plan and Chat then give the home month from the same engine timeline Picture shows, naming the goals saved for first. Options B to D stay as labeled alternatives that plan for the home alone. With the home first, or as the only goal, option A is the current path as before.

A confirmed goal missing a figure (its target or the amount already saved) keeps its place in that order (`goalOrder`, from `incompleteGoals` in `PlanningInputs`). The current path stops there: goals after it get no month in Picture, Plan or Chat until the figure is known, because an unknown amount is never treated as $0. When such a goal comes before the home, option A is withheld and an existing option A step can no longer be accepted; Picture names the missing figure on the home card; Plan says what to add; Chat asks for the first missing figure, one question at a time. A missing figure on a goal after the home does not delay the home. A goal already fully saved adds no months. This limits only the forecast: today's balances (`EngineSnapshot.balances`, which action progress reads) include every goal whose figures are known, whatever its place in the order, so a reported contribution can still bring a goal to its target and release the steps that wait on it.

A home option is `unavailable` (reason `post_purchase_budget`) when the housing costs leave nothing in necessities after the purchase, for example rent equal to all necessities and a $0 owner cost. These are valid entries; no emergency budget can be measured from them, so no figure is shown, nothing is invented and the person's values are kept. Today, Safety, Freedom, goals and existing plan steps keep working.
