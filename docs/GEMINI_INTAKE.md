# Gemini conversational intake — fictional milestone

Branch `feat/gemini-conversational-intake`, based on PR #30 at `3ca7c68f716696f6b5a78ee33884f8a30a605932`. Product basis: PR #31's [planning framework](https://github.com/Steveaub/wealth-advisor/blob/2c3ce86d082fcd99d95594109052b2ca035db1dc/docs/WEALTH_ADVISOR_PLANNING_FRAMEWORK.md), financial rules and release gates. No existing PR, main or provider integration branch was changed or merged. `/intake` is the new experience; `/prototype` and `/` remain available.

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

## Five-minute founder conversation

1. “I am married with 2 kids. I take home $8500 a month. I want to buy a home and retire.” Review and confirm household/income and both goals. Before confirmation, income must remain “Not confirmed.” Expect retirement's monthly-spending follow-up rather than a total nest-egg question.
2. Interrupt: “What are emergency savings?” Get a short explanation, with outstanding intake still available. Try “Let us focus on the home purchase instead.” The advisor should follow the change of subject rather than enforce retirement first.
3. “Actually my monthly income is $9000.” It is a proposed correction; the diagram must keep $8500 until the replacement is confirmed. Discarding leaves the old value. Confirm it, then resume.
4. “My retirement spending is about $6000 per month.” Confirm the estimate; the profile must keep the estimate label. Retirement is monthly lifestyle spending, not a cash-purchase target.
5. “Essentials $4000, other must-pay bills $500 and meals out $1000. Emergency savings $30000 and investments $416666.67.” Confirm each. Expect **6.0 cash months** and about **2.8 investment-funded lifestyle months each year**, using the disclosed assumptions. These are separate preliminary calculations, not a complete recommendation. Unknown debt/household/risk details stay missing.
6. Try an annual salary, empty/oversized text, discard/correct, consent withdrawal, cancellation and clear/reset. Annual income must not silently become monthly after-tax income. Clearing or withdrawing consent prevents late responses restoring notes. Previous Google processing cannot be recalled. Reload clears the page's intake profile.

Record exact fictional inputs, browser/device, response mode, expected versus observed result and redacted screenshots on the dedicated intake PR. Do not claim research success, live connectivity or provider free-tier eligibility from mocked browser tests.

## Validation and remaining limits

Local results: **128 unit/API tests and 40 desktop/mobile Chromium browser tests passed, zero skips/failures in the final run**. Lint, TypeScript, production build, formatting, Gitleaks and production dependency audit passed; the browser bundle contained no Gemini credential/header/destination markers. The initial connectivity preflight exited 2 before secure prerequisites were present. After secure binding and the founder’s free-tier confirmation, live connectivity passed. A four-turn real-model fixture covered household/income + home/retirement goals, emergency interruption, an income correction, then monthly retirement spending and cash/investment facts. All four responses used Gemini; review actions were explicitly simulated for known fictional fixture answers. Before correction confirmation the old income remained $8,500; afterward it became $9,000. Confirmed inputs produced 6.0 cash months and about 2.8 investment-funded lifestyle months/year. No provider bodies, credentials or real personal data were logged. The browser acceptance remains mocked; this live check used the production server adapter and deterministic engines, not a claim of a hosted release. An initial browser rate-limit assertion matched Next’s hidden route announcer as well as the visible message; it was scoped to the visible message, with no assertion disabled.

Focused tests cover review/supersession, estimates/missing values, source evidence, multiple goals, interruptions, monthly retirement, bounded numbers, malformed/oversized responses, timeout/HTTP errors, consent/free-tier gates, fixed destination/header/redirects, safe fallback, quota controls and the mocked conversation on desktop/mobile Chromium. Original RC/prototype tests remain enabled. Production dependency audit and secret scans run; development advisory #24 remains unchanged. Model prose is untrusted, schema-bounded and screened for numeric claims and explicit investment instructions; this is not a proof against every semantic hallucination. Numerical observations are separately deterministic. No public deployment, authentication/tenant storage, comprehensive accessibility, physical-device, Safari/Firefox or certified security/legal review is claimed.

### Founder interruption regression (PR #32 follow-up)

The server previously treated any occurrence of “retirement” as a request to ask
for retirement spending. This overrode Gemini's selected question even when the
user said “Before we talk about retirement.” The fallback also prioritized an
existing retirement goal and matched “household” as “house”. The structured
response contract allowed only a short acknowledgement and one question, while
calculated observations appeared separately; acknowledgement alone did not answer
the requested assessment.

Response selection now recognizes a current-finances review before either path
returns a reply. It gives bounded observations from **confirmed** notes using the
existing summary/financial engines, explains incomplete cash-flow information,
and asks one relevant follow-up about debt rates, required payments, savings
commitments or near-term cash needs. Proposals and corrections remain unused
until confirmation. Gemini receives explicit interruption/topic-priority guidance;
its numeric/advice screening and extraction validation are unchanged. Retirement
is not forced merely because the word appears. The original unanswered retirement
question remains derivable from the unchanged profile and is offered when the
user asks to return to retirement.

Topic preference is inferred only from recent user turns (never assistant text),
not persisted as a financial fact. This is a narrow prototype response policy,
not general intent understanding or a comprehensive advisory plan. Recent history
is bounded; long conversations can lose earlier topic preferences. Local fallback
still has limited extraction. Required-payment totals do not establish individual
credit-card terms or whether reported bills overlap; clarify before recommendations.

Repeatable founder check: enter fictional income, necessities, other bills,
meals out, emergency cash, investments and credit-card debt; confirm the notes.
Ask how the household is managing money, then say “Before we talk about retirement,
can we focus on my current financial situation?” Expect a preliminary assessment,
missing debt/cash/savings details and one current-finances question, not retirement
spending. Repeat with unconfirmed notes: no calculated runway should appear.
Say “Let’s return to retirement” to resume the deferred monthly-spending question.
Automated regressions include the founder's full verbatim interruption, the
previous repeated retirement reply, wrong model question selection, provider rate
limits, confirmation safeguards and desktop/mobile rendering. Provider responses
are mocked for these regressions; no claim of universal live-model behavior.

Validation for this follow-up: 135 unit/API tests and 42 desktop/mobile Chromium
browser tests passed, plus lint, TypeScript, production build, formatting, diff
checks, Gitleaks history/source scanning and a zero-finding production dependency
audit. The existing development-only dependency advisory tracked in #24 remains.
No new live-provider call was needed for this deterministic response-selection
fix; live transport evidence above predates this follow-up.
