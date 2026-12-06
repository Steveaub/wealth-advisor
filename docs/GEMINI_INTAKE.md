# Gemini conversational intake — fictional milestone

> **Retired (December 6, 2026, DECISIONS F-23).** Gemini is no longer used by any route; OpenAI is the only live provider ([OPENAI_INTAKE.md](OPENAI_INTAKE.md)). This page is kept as history.

Branch `feat/gemini-conversational-intake`, based on PR #30 at `3ca7c68f716696f6b5a78ee33884f8a30a605932`. Product basis: PR #31's [planning framework](https://github.com/Steveaub/wealth-advisor/blob/2c3ce86d082fcd99d95594109052b2ca035db1dc/docs/WEALTH_ADVISOR_PLANNING_FRAMEWORK.md), financial rules and release gates. PRs #29–#31, main and provider integration branches remain unchanged; no merge or deployment. `/intake` is the new experience; `/prototype` and `/` remain available.

## What is implemented

Natural-message intake has a server-only Gemini adapter, bounded JSON extraction and reviewable household, income, expenses, assets, debts and goals. It supports topic changes, interruptions and corrections rather than a questionnaire index. Multiple goals can be proposed from one message. Retirement begins with desired monthly lifestyle spending, never a lump-sum goal. This is fictional intake, not a comprehensive financial plan or personalized investment recommendation.

Missing, proposed, estimated and confirmed information is visible. Every numeric extraction must have a matching numeric token and an exact quote in the current message. Annual/weekly evidence cannot be assigned directly to monthly fields. Values are bounded and converted to cents deterministically, not by Gemini. User review confirms each fact; it does not independently verify the report. The prior confirmed value remains active until its correction is confirmed; estimates retain their estimate flag. Discarded/superseded notes remain in page memory for review. No model output directly changes the calculator.

The existing deterministic emergency and freedom engines generate the numeric preliminary observations. Cash runway requires confirmed designated cash, necessities, other must-pay bills and meals-out spending. It assumes half of meals-out/fun is retained, excluding optional travel; mandatory travel belongs in necessities. Investment-funded lifestyle months require confirmed investments and monthly retirement spending; an explicit illustrative 4% withdrawal assumption is not return, volatility, forecast or guaranteed survival. Unknown values are never replaced with example balances or invisible zeros. No full allocation recommendation is produced during this intake.

## Mocked versus live status

Development and browser acceptance use mocked provider responses or the clearly labeled bounded local fallback. Local fallback recognizes only a limited set of explicit phrases; it is not a substitute for live natural-language understanding. It preserves notes and asks a follow-up on failures, unavailable configuration or quotas. No retry, alternative model, paid provider, live accounts or money movement is enabled.

**Live fictional intake verified.** The fixed model is `gemini-3.5-flash-lite`. Official pricing lists free standard input/output, the model page lists a stable endpoint (July 2026), and the founder confirmed the key’s project uses the free tier. Authenticated model access, a real multi-goal generation and a four-turn fictional conversation passed. Project billing status is an operator attestation, not something model metadata proves. Future operators must verify current pricing, regional eligibility and unpaid project/billing status before enabling their key.

Live setup exposed two issues. Node needs `NODE_USE_ENV_PROXY=1` in this Cloud environment to reach Google through its supplied HTTPS proxy. Flash 3.8 generation then timed out at the 12-second application deadline, including a bounded 40-second diagnostic and a separate client check. Flash-Lite returned promptly, so the fixed candidate was deliberately changed after verifying its free-tier listing; there is no automatic model switch or paid fallback. Live output also exposed inconsistent structure, so requests now include the JSON schema generated from the same Zod contract the server validates. Server evidence/number/confirmation checks remain authoritative. No TLS verification was disabled, no key was printed, and no credential file was created.

Official references to verify: [pricing](https://ai.google.dev/gemini-api/docs/pricing), [models](https://ai.google.dev/gemini-api/docs/models), [terms](https://ai.google.dev/gemini-api/terms), [specific model capabilities](https://ai.google.dev/gemini-api/docs/models/gemini-3.5-flash-lite). Free-tier quotas and eligibility can change. The application cannot inspect a project's billing tier; `GEMINI_FREE_TIER_CONFIRMED` is an operator attestation, not a provider-enforced spend cap. Do not use a billed project.

## Secure Codex Cloud setup (after mocked gates)

Never put the key in ordinary chat, source, a browser variable, a URL query, command text or logs. Use the Personal vault / Add personal secrets UI:

- Type: **Network secret**; name and environment variable: **GEMINI_API_KEY**.
- Allowed HTTPS destination: **generativelanguage.googleapis.com** only (hostname, no path/scheme).
- Add the actual key only in the secure value field. This may bind a proxy placeholder; do not copy it out or treat it as a raw local token.
- Review/save the environment draft and publish/apply it when the UI requests publication. Secret/network changes may need a new process/environment. The provider key must belong to an unpaid/free project, with billing disabled.
- Keep `GEMINI_INTAKE_ENABLED=false` and `GEMINI_FREE_TIER_CONFIRMED=false` until current eligibility and terms are verified. Only then enable both for the explicit fictional connectivity check. The key is optional for other users and for mocked/local tests.

Cloud Node processes require `NODE_USE_ENV_PROXY=1` to use the supplied HTTPS proxy; this non-secret setting is saved in the environment draft. Saving does not apply/publish it. Current verification used it explicitly per process. Direct Windows connections do not need this setting unless they also use an HTTPS proxy.

The supported request uses the fixed HTTPS endpoint and `x-goog-api-key` header, with redirect rejection, timeouts, streaming response limits and no credential/body logging. No configurable provider URL/model override exists. API input is same-origin JSON, at most 48 KB, 1,400-character messages and bounded history/profile. Credential-like text is rejected. Per-instance controls allow twenty intake requests/minute, one live call at a time and thirty live calls/process; they reset on restart and are not distributed authentication, a financial spend cap or a production abuse defense. Never expose this unauthenticated prototype publicly.

After provisioning and verification, explicitly run:

```bash
NODE_USE_ENV_PROXY=1 GEMINI_INTAKE_ENABLED=true GEMINI_FREE_TIER_CONFIRMED=true npx tsx scripts/verify-gemini.ts
```

It first checks the fixed model metadata, then makes one fictional generation, checking home/retirement goals and income proposals. It prints only sanitized status, never prompts, response bodies or keys. Without prerequisites it exits 2 without a provider request. A successful model check does not establish free pricing; that is a separate prerequisite. Do not run provider checks automatically during install, CI or app startup.

## Test on Windows (PowerShell)

Install Git and Node.js 24. In an existing checkout, commit/stash unrelated local work before switching branches:

```powershell
git fetch origin
git switch feat/gemini-conversational-intake
git pull --ff-only origin feat/gemini-conversational-intake
npm ci
npm run build
npm exec next start --hostname 127.0.0.1 --port 3000
```

If PowerShell blocks `npm.ps1`, use `npm.cmd` and `npx.cmd` for the same commands. Open `/intake` on port 3000 on your computer. No key is needed to test local fallback and confirmation controls. Stop with Ctrl+C before rebuilding. No merge or hosting is required.

For **live** Windows evaluation only after verifying the free/unpaid project and current model eligibility, use a hidden local prompt rather than storing the key in a file/history:

```powershell
$geminiSecret = Read-Host 'Gemini API key (hidden)' -AsSecureString
$env:GEMINI_API_KEY = [System.Net.NetworkCredential]::new('', $geminiSecret).Password
Remove-Variable geminiSecret
$env:GEMINI_INTAKE_ENABLED = 'true'
$env:GEMINI_FREE_TIER_CONFIRMED = 'true'
npx tsx scripts/verify-gemini.ts
if ($LASTEXITCODE -ne 0) {
    $env:GEMINI_INTAKE_ENABLED = 'false'
    throw 'Verification failed. Live intake disabled; no alternate model will be used.'
}
npm exec next start --hostname 127.0.0.1 --port 3000
```

The key exists in that server process environment; never print it or copy a Cloud proxy placeholder into Windows. In `/intake`, read the data disclosure and select both fictional-data consent and Google-processing consent. Live responses identify Gemini; failures identify local fallback. After stopping the server, `Remove-Item Env:GEMINI_API_KEY` and remove the two enablement variables or close the PowerShell window. No real financial details, account identifiers or personal information.

To measure the live model on the fictional conversation evaluation set (outcomes only, never in CI), first run `npm run eval:gemini-live -- --dry-run` to see the call count, then `npm run eval:gemini-live -- --budget=N` in that same shell instead of starting the server. See [CONVERSATION_EVAL.md](CONVERSATION_EVAL.md).

## Five-minute founder conversation

1. “I am married with 2 kids. I take home $8500 a month. I want to buy a home and retire.” Review and confirm household/income and both goals. Before confirmation, income must remain “Not confirmed.” Expect retirement's monthly-spending follow-up rather than a total nest-egg question.
2. Interrupt: “What are emergency savings?” Get a short explanation, with outstanding intake still available. Try “Let us focus on the home purchase instead.” The advisor should follow the change of subject rather than enforce retirement first.
3. “Actually my monthly income is $9000.” It is a proposed correction; the diagram must keep $8500 until the replacement is confirmed. Discarding leaves the old value. Confirm it, then resume.
4. “My retirement spending is about $6000 per month.” Confirm the estimate; the profile must keep the estimate label. Retirement is monthly lifestyle spending, not a cash-purchase target.
5. “Essentials $4000, other must-pay bills $500 and meals out $1000. Emergency savings $30000 and investments $416666.67.” Confirm each. Expect **6.0 cash months** and about **2.8 investment-funded lifestyle months each year**, using the disclosed assumptions. These are separate preliminary calculations, not a complete recommendation. Unknown debt/household/risk details stay missing.
6. Try an annual salary, empty/oversized text, discard/correct, consent withdrawal, cancellation and clear/reset. Annual income must not silently become monthly after-tax income. Clearing or withdrawing consent prevents late responses restoring notes. Previous Google processing cannot be recalled. Reload clears the page's intake profile.

Record exact fictional inputs, browser/device, response mode, expected versus observed result and redacted screenshots on the dedicated intake PR. Do not claim research success, live connectivity or provider free-tier eligibility from mocked browser tests.

## Validation and remaining limits

Initial milestone results at `46ae22c`: **128 unit/API tests and 40 desktop/mobile Chromium browser tests passed, zero skips/failures in the final run**. Lint, TypeScript, production build, formatting, Gitleaks and production dependency audit passed; the browser bundle contained no Gemini credential/header/destination markers. The initial connectivity preflight exited 2 before secure prerequisites were present. After secure binding and the founder’s free-tier confirmation, live connectivity passed. A four-turn real-model fixture covered household/income + home/retirement goals, emergency interruption, an income correction, then monthly retirement spending and cash/investment facts. All four responses used Gemini; review actions were explicitly simulated for known fictional fixture answers. Before correction confirmation the old income remained $8,500; afterward it became $9,000. Confirmed inputs produced 6.0 cash months and about 2.8 investment-funded lifestyle months/year. No provider bodies, credentials or real personal data were logged. The browser acceptance remains mocked; this live check used the production server adapter and deterministic engines, not a claim of a hosted release. An initial browser rate-limit assertion matched Next’s hidden route announcer as well as the visible message; it was scoped to the visible message, with no assertion disabled.

Focused tests cover review/supersession, estimates/missing values, source evidence, multiple goals, interruptions, monthly retirement, bounded numbers, malformed/oversized responses, timeout/HTTP errors, consent/free-tier gates, fixed destination/header/redirects, safe fallback, quota controls and the mocked conversation on desktop/mobile Chromium. Original RC/prototype tests remain enabled. Production dependency audit and secret scans run; development advisory #24 remains unchanged. Model prose is untrusted, schema-bounded and screened for numeric claims and explicit investment instructions; this is not a proof against every semantic hallucination. Numerical observations are separately deterministic. No public deployment, authentication/tenant storage, comprehensive accessibility, physical-device, Safari/Firefox or certified security/legal review is claimed.

### Founder conversation regressions (PR #32)

The first defect came from treating any mention of retirement as an instruction
to force its spending question. The first fix then introduced a second defect:
it inferred a sticky current-finances mode by scanning older user messages. That
mode overwrote Gemini's answer with a full repeated assessment. Its next-question
logic looked only at confirmed facts, so a newly proposed rate still appeared
missing. The short acknowledgement/question contract also left too little room
to explain a specific financial trade-off.

Response generation now has an explicit **per-turn** intent: intake,
current-finances review, specific question, or resume intake. An exact quote from
the current message must support the intent; history provides context without
latching a response mode. Gemini's separately bounded explanation answers the
current question before one follow-up. Only a current review intent selects the
deterministic overview. Local fallback no longer scans history for topic modes;
it remains a limited parser, not a substitute for general conversational reasoning.

Confirmed, proposed and estimated notes all count as supplied information for
conversation/question selection. Only confirmed notes reach calculations.
Source-grounded debt rate/payment notes are acknowledged explicitly as awaiting
confirmation. The payment amount and whether it is included in other bills are
reviewable **informational details**: they are never added independently to costs.
An included component cannot replace an existing confirmed bill total during
extraction. Do not infer that an actual payment is a required minimum; clarify it.
Separate payments still require an explicit, reviewed aggregate-bill update before
being reflected in calculations. No debt amortization engine or allocation plan
was added.

The regression fixture in `tests/fixtures/founder-intake.ts` contains fictional
income, expenses, cash, investments and debt, the earlier unwanted retirement
reply, the founder's full interruption, and this exact follow-up:

> The credit card interest rate is 24%, and we're paying $350 a month toward it.
> That $350 is already included in the $500 of other bills I mentioned. We still
> want to buy a bigger house in three years. Should we focus on eliminating the
> credit card debt first, or saving for the down payment?

Expected: acknowledge the pending notes; discuss how costly debt competes with a
house deposit while protecting required bills and emergency liquidity; explain
uncertainty and ask one relevant missing detail, not the rate or purchase timeline
again. No exact payoff date, allocation or comprehensive recommendation is
supported. The confirmed $500 bills total and 6.0 cash months stay unchanged both
before and after confirming the included payment. “Let’s return to retirement”
resumes the monthly lifestyle question from the unchanged goal/profile context.
No extra financial pyramid layer or interface redesign is involved.

Mocked regressions exercise current intent versus older history, a deliberately
repeated model rate question, proposed/estimated/confirmed answers, malformed
intent evidence, rate-limit fallback, confirmation and bill inclusion. The
existing desktop/mobile founder journey now includes the follow-up and pending
review controls. All original journeys remain enabled.

The explicitly authorized live fixture also passed **four real Gemini turns**:
initial intake, review interruption (with the legacy unwanted reply in context),
specific debt/house question, and retirement resumption. The three new notes stayed
proposed until simulated founder review of this known fictional fixture; both
pending and confirmed payment details left deterministic results unchanged.
An initial live attempt fell back on the overview turn; a diagnostic replay and
subsequent full run passed. The first fallback's precise cause was not recovered;
model/transport nondeterminism and safe validation fallback remain limitations.
Diagnostics emitted structural flags only, never provider bodies or credentials.
The live run used the existing domain-restricted secret, the founder's approved
unpaid project, `NODE_USE_ENV_PROXY=1`, and the fixed Flash-Lite model. Current
Google pricing was rechecked: standard input/output free, unpaid processing used
for product improvement. No runtime retry, alternate model or paid fallback.

Repeat the live fixture **only with explicit authorization**, current free-project
eligibility and fictional-data processing consent:

```sh
NODE_USE_ENV_PROXY=1 GEMINI_INTAKE_ENABLED=true GEMINI_FREE_TIER_CONFIRMED=true npx tsx scripts/verify-gemini-founder.ts
```

The script is not run by install, CI or startup. It uses the secure server-side
credential already supplied by the environment and prints only acceptance status.
For Windows, use the local-only PowerShell startup instructions above and paste
the fictional fixture messages into `/intake`; review/confirm initial notes, leave
the follow-up notes pending, then confirm them and verify bills/runway do not change.

Limits: model intent and semantic question labeling can still be wrong. A field
identified as already supplied is not re-asked; open-ended paraphrases still rely
on model judgment. Recent conversation context is bounded, while structured active
facts/goals persist in page memory. Local extraction is limited, unknown payment
terms/bill overlap need clarification, and no comprehensive advisory plan or
production readiness is claimed. Confirmation, privacy and engine boundaries are
unchanged; no dependencies, merge or deployment were introduced.

Final follow-up validation: **141 unit/API tests and 42 desktop/mobile Chromium
browser tests passed**, plus lint, TypeScript, production build, formatting, diff
checks, checksum-verified Gitleaks history/source scans and a browser-bundle check
for credential/header/provider markers. Production audit found zero vulnerabilities.
The full audit retains five high-severity development dependency entries from the
existing braces advisory GHSA-vfj7-8cjw-p6xm, tracked in #24. No dependency upgrades,
suppressions or unrelated fixes were introduced.

### Conversation reliability review (follow-up to PR #32)

Independent review of `4f6a325` found that most fallbacks and scripted-feeling replies came from application post-processing, not the model.

**Root causes established in code.** Not confirmed against live traffic: earlier fallbacks were never categorized.

1. _All-or-nothing prose validation._ Any digit, `$`, `%` or `?` in the acknowledgement or explanation, any digit in the question, a question-mark count other than one, a non-exact `intentEvidence` quote, or the word "guarantee" (including "not a guarantee") discarded the entire Gemini turn and switched to local fallback. Natural answers to "24% card vs house deposit" or "retire at 60 on $7,000 a month" restate numbers, so they failed. The mocked tests passed only because their scripted explanations contained no digits. Empty `intentEvidence`, question or evidence strings also failed the whole schema.
2. _Deterministic overrides of model replies._
   - A retirement-spending question was forced whenever intent was `intake` and a retirement goal existed.
   - The entire reply was replaced by a canned overview on `current_finances`.
   - A canned house question replaced repeated questions.
3. _Fallback re-asking supplied facts._ The local parser missed "spend $7,000 monthly in retirement", and `nextField` forced the spending question whenever the message mentioned retirement.
4. _Lost context._
   - There was no field for retirement age.
   - The client sent 8 history turns while the server accepts 12.
   - Exact-character evidence matching dropped facts over curly versus straight apostrophes; a dropped fact then looked missing and was re-asked.
5. _No diagnostics._ One catch-all hid timeouts, schema errors, prose rejections, `MAX_TOKENS` and the 30-call process cap behind the same message.

**Changes (proposal pending founder review).**

- _Typed grounding rule (FINANCIAL_RULES rule 10), `src/lib/intake/grounding.ts`._ See "Typed financial output validation" below. Explicit trading or money-movement instructions still withhold the whole turn (`unsafe_advice`).
- _Overrides removed._
  - The model's answer is never replaced.
  - On `current_finances` the engine's confirmed runway sentence is appended. A model question that steers that review back to retirement is replaced with a review-relevant question.
  - A question for an already-supplied field (confirmed, proposed or estimated) is replaced with the next missing field's question.
- _Richer model context._ Compact profile (labels, formatted values, status), `alreadyAnswered`, `stillMissing` and confirmed-only `calculations` replace the raw fact objects. The prompt now leads with answering the person's question, then one follow-up.
- _Schema tolerance._ Empty evidence or question strings drop only that item; the server supplies a question when needed.
- _Evidence matching_ tolerates curly/straight quotes but stores the person's exact original text.
- _New profile field `retirementAge`_ (detail only, reviewable, never used by calculators). This is the one profile addition, made so "retire at 60" is not forgotten once history scrolls.
- _Client history_ now sends 12 turns, matching the server bound.
- _Local fallback_ recognizes retirement-spending phrasing in either order and retirement age, and only prioritizes retirement when that message is about retirement and the spending is still unanswered.
- _Safe fallback categories._ Responses carry `fallbackReason` and the server logs one line with only a category: `no_provider_consent`, `not_configured`, `busy`, `call_cap`, `rate_limited`, `bad_request`, `auth_rejected`, `http_error`, `timeout`, `network`, `incomplete`, `invalid_json`, `schema_mismatch` or `unsafe_advice`. Sentence-level adjustments log category names only. Neither logs messages, figures, model bodies or keys.

**Unchanged:**

- Confirmation before calculation.
- Exact-quote and numeric-token evidence for facts.
- No annual-to-monthly conversion.
- The included-payment double-count guard.
- Transport, size, origin and credential limits.
- No retry, no alternate or paid model.
- The 30-call process cap, now reported as `call_cap`. Restart the server between long founder sessions.

**Validation (mocked).** `conversation-regression.test.ts` runs one continuous conversation with realistic model mistakes:

1. Household and two goals.
2. A current-finances interruption that drifts to retirement and adds an invented sum.
3. The 24% card versus house question with an invented savings figure, a repeated rate question and a double-count proposal.
4. The $350 payment already inside bills.
5. Returning to retirement with a repeated spending question.
6. An investment correction.

It also replays the conversation under rate limiting and covers each fallback category. These tests verify our pipeline, not live model quality. Live behavior still needs `scripts/verify-gemini-founder.ts` and a founder conversation.

**Known limits:**

- The typed grounding rule is strict. A model that rounds an engine figure ("about 5 months" for 4.9), or restates a figure in a unit we do not read, loses that sentence.
- Intent and semantic question choice still depend on the model.
- The local fallback remains a limited parser.

### Typed financial output validation (Codex review of PR #33)

Codex found three defects in the first version of the grounding rule:

1. A regex sentence splitter cut "1.5" at the decimal point, turning a correct 1.5-month figure into a standalone "5 months" claim.
2. Grounding compared bare values, so an age of 60 justified an invented 60% withdrawal rate.
3. Any negation anywhere in a sentence excused a guarantee ("Don't worry, this is guaranteed").

They were replaced with one structural model rather than per-case patterns:

- **Typed quantities.** Every number (digits or spelled out, e.g. "three years", "two thousand dollars") is read as value + unit + period. Units are dollars, percent, months, years, age, count or none; periods are per month, per year or none (a balance). An amount per month or per year with no other unit is dollars. Plan labels such as 401(k) are names, not amounts. A bare spelled-out word with no unit ("one option") is not a figure.
- **Typed sources.** A model figure must match, in value AND unit, one of three sources. A claimed period must also match the source's period.
  - The person's own messages, read with the same reader.
  - An active profile fact, typed by its field: `*Cents` fields are dollars, monthly if the field is monthly; `debtRatePercent` is percent; `retirementAge` is age; `dependents` is count; `emergencyTargetMonths` is months.
  - A deterministic engine result: runway months, investment-funded lifestyle months per year, and the illustrative 4% withdrawal assumption, which is now also disclosed to the model as a labeled assumption. Engine results use confirmed facts only.

  Discarded and superseded facts are not sources.

- **Atomic numbers and sentence-local context.** Sentences come from the standard `Intl.Segmenter` (ICU). A boundary that would fall inside a number merges the sentences. Unit context is read only within the number's own sentence, so dropping a neighbouring sentence cannot retype a figure.
- **No-alteration invariant.** Processing only keeps or drops whole, verbatim sentences. The final text is re-read, and its figures must be an exact subset of the original's and grounded. Otherwise all model prose for that part is withheld (`invariant_failed`). Reply length fitting drops only trailing model sentences; the pending-notes acknowledgement, the deterministic runway line and the question are never cut.
- **Guarantee scope.** A guarantee word is excused only when a negator is among the three preceding words in the same clause, and that clause has exactly one negation. Clauses are split on punctuation and conjunctions. Double negatives are treated as claims.

Regression tests: `src/lib/intake/grounding.test.ts`. Reintroducing each old behavior fails 4, 5 and 6 of those tests respectively.

Remaining limits:

- Concept binding is at the unit level. A 24% card rate could still ground a misattributed "24% of income".
- A figure the person typed can be restated with a different meaning in the same unit.
- Fractions in words ("half") and guarantee synonyms ("risk-free") are not checked.

### HTTP 400 on the first live request (diagnosis, no live calls made)

- **Request structure ruled out as a regression.** Comparing offline-captured request bodies (no network) of the live-verified `4f6a325` and PR #33 shows the same endpoint, header, top-level keys, `generationConfig` keys and JSON Schema keyword set (`$schema`, `type`, `properties`, `required`, `additionalProperties`, `enum`, `anyOf`, `items`, `maxItems`, `maxLength`), and a body of about 7.4 KB. PR #33 only removed `minLength` and added the `retirementAge` enum value.
- **Documented 400 causes.** Google's docs list malformed requests and unmet prerequisites (e.g. billing) as 400 causes, and the troubleshooting page also names invalid API keys among the "client errors". In Google's classic error format an invalid key is a 400 `INVALID_ARGUMENT` with reason `API_KEY_INVALID`. An unbound proxy placeholder reaching Google as the key would fit this; that is unconfirmed.
- **Errors are now classified.** Failed provider responses are classified by `providerErrorSummary`. It reads at most 8 KB and logs only allowlisted identifier-shaped tokens: HTTP status, Google `status`, snake_case `code`, `ErrorInfo.reason`, and `body=google|other|unreadable`, which separates a gateway or proxy 400 from Google. The provider message, prompts and credentials are never output.
  - 400 maps to `bad_request`; 401/403 to `auth_rejected`.
  - `verify-gemini.ts` uses the same summary for its metadata check; both live scripts print the fallback category.
- **Next step.** One authorized run of `verify-gemini.ts` will identify the cause, e.g. `http=400 body=google status=INVALID_ARGUMENT reason=API_KEY_INVALID`. If `body=other`, the request was rejected before reaching Google.

## Structured-output 400 and action requests (November 2026)

The free-tier key, project and `gemini-3.5-flash-lite` metadata checks passed, but every generation request returned `400 INVALID_ARGUMENT` with only Google's generic message ("Request contains an invalid argument."). Controlled, fictional, single-call experiments isolated it:

| Response schema sent                                        | Result |
| ----------------------------------------------------------- | ------ |
| None                                                        | 200    |
| acknowledgement, question, facts, goals (the October shape) | 200    |
| That, plus `requests`                                       | 400    |
| `requests` with its `type` property renamed                 | 400    |
| Full schema without `maxItems` on `requests`                | 400    |
| Full schema with every `requests` item property required    | 400    |

Every rejected schema contained `requests`. Rather than reshape it again, the model is no longer asked for action requests at all:

- The schema sent to Gemini has no `requests`. All of its properties are required, nullable fields use the documented type-list form, and it carries no `$schema` or `temperature`.
- Action cards (accept, report, compare, try an amount, choose an option) come only from the app's deterministic parser (`localRequests`), in Gemini mode as in local mode. They are still validated against the engine view, and nothing changes without the person's click.
- A `requests` key in a model reply is tolerated and ignored, never forwarded.
- Cost: Gemini mode inherits the parser's limits. Each of these fails closed: no card is shown and nothing changes. The person can still report or accept from the Plan view.
  - Amounts tried inside free-form questions ("If we put $2,000 a month toward it instead, would that be faster?") are not drafted (#48).
  - A reported amount takes its destination only from its own words (Codex reviews of PR #53). That means the stretch of its sentence between the previous amount or clause break (`;`, `:` or a dash) and the next one: after the amount ("…$900 into emergency savings"), or opening that stretch ("Into our brokerage account, I moved $500"). If both are stated and differ, the destination is unclear.
  - When a message reports several amounts, each must be bound, and only one may match an accepted step. "Into our brokerage account, I moved $500. I added $900 into emergency savings." offers only the $900 emergency report. "Into our brokerage account, I moved $500; there is $12,000 in emergency savings." offers nothing, because the $500 went to brokerage.
  - When an amount's destination cannot be bound ("I moved $500 and there is $12,000 in emergency savings."), no card is offered and the reply asks which account that amount went into.
  - One amount naming two or more accounts ("I moved $500 into emergency savings and my IRA, split equally", in either order, with "and" or "or") is never divided or guessed: no card is offered and the reply asks the same question.
  - Account names come from the shared vocabulary (`bucket-words.ts`): emergency, reserve, rainy day, cushion and safety for emergency savings; invest…, portfolio, brokerage, retirement, 401(k) and IRA for investments. Other names give no card.

Removing `requests` alone was not enough: the next connectivity call was still rejected. A two-step bisection then found the second cause in one call. The schema minus `questionField` was accepted (200). `questionField` was the only nullable field, an 18-value enum or null, and Gemini rejected it in both forms tried: `anyOf` with a null branch, and the documented type list. The schema sent to Gemini now has no null anywhere. `questionField` is a required string enum of the 18 fields plus `"none"`, and the app reads `"none"` back as `null`, so its own contract and question tracking are unchanged.

Making `questionField` a plain enum was still rejected, so null was not the cause either. One more probe found the real cause: the same request with no `maxItems` on facts and goals returned 200, and the reply passed the app's validation (income $8,500, home and retirement goals). Google expands a bounded array into one copy of its item per position, so 15 fact positions, each with the 18-value field enum, put the schema at the provider's complexity limit. Adding either `requests` or `questionField` then tipped it over. The schema sent to Gemini now has no `maxItems` anywhere, and the app still enforces at most 15 facts and 8 goals on every reply. The earlier changes are kept because each is safer on its own terms: no model-originated requests, and no nullable enum.

`scripts/verify-gemini.ts --show-provider-error` prints Google's error message, redacted and cut to 500 characters, for the opt-in connectivity check only. One live connectivity call with this schema is still required before the 16-call evaluation.

## Progressive intake: one question at a time (PR #65)

The advisor asks for one missing figure per turn, in every mode.

- **Order** (`nextField` in `src/lib/intake/discovery.ts`): take-home pay, necessities, other bills, meals out and fun, optional travel, emergency cash, the monthly set-aside, investments, debts, then the household profile (who shares the finances, income steadiness, preferred backup months). A figure confirmed or waiting for review is never asked for again. Optional travel is asked with the spending breakdown; nothing but Today waits on it.
- **Questions** live in `src/lib/intake/questions.ts`, shared by the local parser, the Gemini fallback question and the scripted walkthrough.
- **Short answers**: a message's only amount is read as the answer to the field the last question selected (`askedField` in `questions.ts`, matched by the template's exact words), unless the message corrects an earlier figure ("Actually, it's $15,000"). The amount is still judged in the person's own words (period, tax basis, category) by `factProblem`; an amount that names another category ("Our electricity bill is $800 a month" after the set-aside question) never becomes the asked figure.
- **Volunteered figures**: each amount the labelled patterns did not read is read in its own clause by the figure that clause names (`fieldsNamed`), only for figures not yet confirmed or waiting for review. A clause naming two figures ("our rent bill") is not guessed.
- **Gemini**: see "The app chooses the question" below. The provider schema is unchanged.
- **Scripted walkthrough**: the home opener and the first three golden replies end with one question chosen from the person's records; once the money figures are known, the home's down payment and closing costs. Negated or hedged home savings are still asked about rather than assumed.
- Nothing is confirmed without the person's click, and an unknown figure is never read as $0.

### The app chooses the question (PR #65 architectural correction)

Two Codex review rounds showed that reading Gemini's free-text question to decide which figures it asked for (`asksSeveral`) could not be made reliable: every new phrasing ("how much you owe on your cards, how much emergency cash…", "how much of your take-home pay do you save…") was a new miss or false positive, and a short answer was then read against that same free text. The founder approved this contract instead:

- **Gemini** interprets the message: it proposes facts and goals, identifies the intent and writes the grounded acknowledgement and explanation. Its `questionField` is a _suggestion_. Its `question` text is never shown.
- **The app** validates the proposals, then selects exactly one field (`selectedField` in `discovery.ts`): Gemini's suggestion when it names a figure the intake asks for (the `nextField` order plus retirement spending and age) that has no confirmed, proposed or estimated answer; otherwise the next missing figure in `nextField` order. It renders that field's template from `questions.ts`. A review of today (`current_finances`) keeps its own review question; a period or tax-basis clarification still replaces the question.
- **Field identity across turns** is carried by the template itself. The reply ends with the exact template text, which is already in the conversation history the client sends, and `askedField` reads it back. No new state, API field or schema change was needed. A question that is not a template (a clarification, the home-cost question, a review question, or a free-text question from an older conversation) selects no field.
- **Short-answer integrity** (`factProblem` in `money-meaning.ts`): when a template selected a field, a bare amount inherits only that field: its month for monthly figures, its after-tax basis for take-home pay, its designation for emergency cash or investments, and its category for spending and the set-aside. "$300." after the optional-travel question is travel, never savings, though both are "set aside". The person's own words still win (an explicit category, a stated period, a correction). For a question that selects no field, the words of the question are still read, but a bare amount answering a question about each month is never a balance: "How much do you set aside for emergencies each month?" → "$500." proposed as emergency cash is asked about ("Is $500 what you set aside each month, or the total you have set aside for emergencies now?"); proposed as the monthly set-aside, it is noted for review.
- **Evidence contract** (Codex reviews of 736b1ab and 328cd36). Every monetary proposal, whoever made it, ends in one check in `factProblem` (`evidenceProblem`), after the field's own rules have given any specific reason (a withdrawn note "for the home", a total, a contribution):
  1. The value must match one amount occurrence in the person's message (`locateFact`).
  2. Its field must be one the words describing that occurrence name (`describedFields`). The nearest words decide: the part of the amount's clause since the last comma, then the whole clause, then its sentence when that sentence holds no other amount. A wider scope is read only when the nearer one names nothing. So "my car loan is still outstanding" never describes the take-home pay before it, and "We'd like to retire at 60 and spend about $7,000 a month" is retirement spending.
  3. Words about other money do not describe the amount. Framing phrases ("After my loan payment, …", "before", "excluding") and what a total includes are removed first. A word inside a longer name for another field does not count: a "loan payment" is a payment, a "retirement account" holds savings, and saving or contributing is never retirement spending. Paying on a debt, or paying with nothing else named, is a debt payment; paying for groceries is groceries.
  4. Only an amount whose words describe no field takes the field of the app's question (a template, or one of the review-of-today questions), and only that field.
  5. Matching the question never excuses explicit words: "We owe $12,000 on our car loan" after the take-home question is not income.
  6. After a clarification, or any question that selects no field (an older free-text question, the home-cost or upcoming-costs question), a bare amount stays unknown.
  7. A correction ("Actually, it's $9,000") keeps its own target and its confirmation step.
  8. Two field rules close the balance-versus-flow gaps: a debt balance is never a monthly or yearly amount, and money put toward retirement is never retirement spending.
- **Debts, payments and double counting** (audit of ba7e74c). Invariants and where each is enforced, all in `money-meaning.ts`:
  1. _One amount, one meaning_: `oneFieldPerAmount` (after validation, in both the Gemini and local paths) drops every note when one occurrence is offered as two additive figures; debt balances and debt payments are now additive too. "My car loan payment is $450 a month" offered as both other bills and a debt payment is neither, rather than guessed.
  2. _A payment is not a balance_: `paymentReading` removes the debt balance from any amount described by paying words ("I pay $300 toward my car loan"); `fieldProblem` also refuses a monthly or yearly debt balance.
  3. _A debt payment needs a debt_: paying words describe a debt payment only when the amount's clause names a debt (loan, card, mortgage, owed, minimum), or its sentence does and the clause names nothing else ("we're paying $350 a month toward it" after "We owe $9,000 on a credit card"). What the payment's own words say it is for comes first (`paymentFor`): the word attached to "payment", or what it is paid "for". Debts are a closed list (car, auto, student, loan, card, credit, mortgage, personal, minimum), so "My club membership payment is $350 monthly, and I still owe on my car loan" is the membership, never the car loan, and "my car payment" is a debt payment. A bare "paid" is not income ("$450 paid monthly"); "get paid" is.
  4. _Explicit categories win_: a clause naming a living expense (necessities, meals out, travel, insurance, utilities, subscriptions, childcare and similar) is never a debt payment: "My rent payment is $1,800 a month" is necessities only.
  5. _Period matters_: a debt payment must state its own monthly period, answer the question about that payment, or correct one; "I pay $300 toward my car loan" is asked about ("Is $300 a monthly amount…?"), never assumed monthly.
  6. _Independent amounts_: each occurrence is judged by its own words, so "$12,000 owed on my car loan and $450 paid monthly" gives a balance and a payment, and equal amounts in separate clauses stay separate.
  7. _No unsupported confirmation_: Gemini's facts reach the review card only through `proposedFact` → `factProblem` → `oneFieldPerAmount`; the reducer confirms only what the card shows. 8. _One known obligation, one category, across turns_ (Codex review of 88b269f): while a debt payment is on record (waiting or confirmed), other bills whose own words describe a debt payment ("My car loan payment is $450 a month", "that same $450 car loan payment") are not noted (`known_debt_payment` in `fieldProblem`). The person is asked whether it is that payment or a different bill; moving the payment into the bills is the inclusion answer (`debtPaymentTreatment`), confirmed like any change. Amounts never decide: "Our other must-pay bills are $450 a month" or a $450 daycare bill is still other bills. When the payment is recorded as separate, the bills question leaves it out (`questionTemplate`: "…not counting the debt payment you already gave me?"), so a short answer to it is another bill. Nothing changes on save or reload: the ledger only ever holds what was confirmed. Sessions saved before this check may already hold the duplicate; without an obligation reference it cannot be found by amount, so they are left as they are (fictional data only).
     Money put into investments each month ("$600 a month into my 401(k)") also describes the monthly set-aside; it never becomes retirement spending or a balance.
- **Explicit requests**: when the person asks a question mid-intake (`answer_question`), the reply answers it and then resumes with one app-selected question, as before; an overview of today ends with its review question instead of an intake one.
- **Trust**: the history is sent by the client, as it always was. A forged template can only select which field a bare amount is checked against; every proposal is still validated and nothing is confirmed without the person's click.
