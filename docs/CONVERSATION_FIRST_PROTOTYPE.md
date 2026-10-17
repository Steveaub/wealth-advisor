# Conversation-first UX prototype

Founder-directed prototype on `prototype/conversation-first-ux`, based on PR #29 / `release/fictional-demo-rc` at `03ce987881eba75e1a36e96382b67984a964376d`. PR #29, its branch and its existing experience are preserved. Proposed visual treatment: warm paper, ink, rust accents and a simple three-level diagram. This is a design for evaluation, not a validated improvement or a production financial adviser.

## Launch and evaluate locally

Use Node 24 and no API credentials:

```bash
git fetch origin prototype/conversation-first-ux
git switch prototype/conversation-first-ux
npm ci
npm run build
npm exec next start --hostname 127.0.0.1 --port 3000
```

Open `/prototype` on port 3000 on your own machine. `/` remains the original release-candidate experience. Stop an existing production server before rebuilding. No merge or deployment is required or authorized.

1. Choose what matters most. Answer the monthly-income question. Review an answer; verify the picture does not change until you confirm. Cancel/edit a proposal to correct it.
2. Continue through bills, lifestyle extras, emergency cash, usable investments, annual goal spending, reserve months and contributions. One question is active at a time. “Your answers” distinguishes confirmed fictional self-reports from remaining example assumptions; edit any answer there. Confirmation updates the diagram. Refresh/start over clears prototype inputs.
3. Try $8,500 income, $4,500 bills, $1,000 lifestyle, $30,000 cash, $416,666.67 investments, $100,000 annual goal, 9 reserve months and $2,000 monthly saving. Expect spending $5,500, saving $2,000 and unassigned $1,000. Default buffer-first gives $2,000 to reserves and $0 to investments. Cash covers 6.0 reduced-budget months; investments model 2.0 lifestyle months each year. Changing annual goal to $50,000 yields 4.0 without changing cash runway.
4. Hover, focus with Tab, or tap Today / Safety / Work Optional. A contextual detail panel explains the selected layer. Wide desktop places it alongside the layers; narrow screens stack it below. Desktop keeps the picture alongside the conversation while scrolling; mobile provides reciprocal jump links with a stacked layout.
5. Explore buffer-first, half-to-each and investment-first. Toggle the target-reached scenario: modeled cash becomes the chosen target, future reserve contribution becomes zero and future investing becomes $2,000. Uncheck to return to confirmed cash. This is neither an achievement nor a transaction.
6. Reduce income below bills: contribution capacity becomes zero in the explicit confirmation proposal, and a spending gap is shown. Do not suggest an unaffordable investment contribution. Try invalid/empty answers: last confirmed picture remains intact.
7. Open assumptions. Change withdrawal and inflation assumptions. Withdrawal is not investment return; volatility/expected returns are explained but not simulated. Inflation changes only the disclosed 10-year spending example, not today's freedom metric.

## Scope and judgment

This is a deterministic guided script, not free-form AI. No parsing/model call, new API, provider access, session storage, database, analytics or dependency was added. React renders input as text; all proposed amounts pass bounded numeric validation and the existing financial engines before confirmation. Data stays in page memory. Existing privacy, API and integration implementation is unchanged. Use fictional details only.

Recommendations explain reserve-gap/refill and investing trade-offs using the existing engine, chosen goal and available contributions. The goal selector does not infer risk tolerance or change an allocation without user choice. All three alternatives remain available. The prototype does not assess debt rates, future purchases, retirement taxation or suitability. Unlike the full RC, this short flow groups lifestyle extras together and retains half in emergency spending; mandatory travel/minimum debt payments belong in bills. Initial planned-purchase earmarks are zero, disclosed in assumptions. It is deliberately not a complete planning intake.

Confirmation may lower the proposed monthly contribution if income/spending edits reduce capacity; that linked change is shown before confirmation. Cash, investments and contributions remain separate, and the target-reached preview never alters confirmed cash. No implied return, portfolio survival guarantee, live monitoring or automatic execution.

## Verification and limits

Focused unit cases cover proposal immutability, existing-engine output, conserved allocations/unassigned income, capacity/deficit validation and hypothetical target transition. Browser coverage exercises eight confirmed answers, corrections, reset, invalid input, hover/focus/tap, target toggling and viewport width on desktop/mobile Chromium. The original RC browser checks remain enabled. Initial new browser failure was an ambiguous alert selector matching Next's route announcer; scope it to the validation message. An overlapping local build was rejected by Next's build lock; the owning build completed successfully. Neither assertion nor build lock was disabled.

Final local results: lint, TypeScript, **96 unit/API tests**, production build (including `/prototype`), formatting, **28 desktop/mobile Chromium browser tests**, secret scanning and production audit passed. No tests skipped. Desktop and mobile screenshots were inspected.

Known development-only dependency advisory #24 remains; production dependencies audit clean. No hosted, physical-device, Safari/Firefox, full accessibility or independent professional/security review is claimed. Financial engines are reused unchanged. Founder evaluation should test whether the questions and visible picture reduce overwhelm; no research outcome is asserted.
