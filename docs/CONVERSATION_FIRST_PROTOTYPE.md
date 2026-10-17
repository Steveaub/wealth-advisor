# Conversation-first prototype — founder whiteboard iteration

Branch: `prototype/conversation-first-ux`; review: [PR #30](https://github.com/Steveaub/wealth-advisor/pull/30), targeting `release/fictional-demo-rc`. PR #29 remains at `03ce987881eba75e1a36e96382b67984a964376d`; its branch and original `/` experience are unchanged. No merge or deployment.

## Local launch

Use Node 24, no financial or model credentials:

```bash
git fetch origin prototype/conversation-first-ux
git switch prototype/conversation-first-ux
npm ci
npm run build
npm exec next start --hostname 127.0.0.1 --port 3000
```

Open `/prototype` on port 3000 on your own machine. Stop the production process before rebuilding. Inputs stay in page memory and disappear on refresh/start over. Use fictional data only.

## Visual direction and scope

The founder's two whiteboard photographs are the primary composition reference: a single triangle split into Today at the tip, Safety in the middle and Work Optional at the base. Monthly income enters from the left, branches toward the three layers, and spending leaves Today on the right. Monthly allocation labels are distinct from current savings/investment balances. Other goals sit outside this permanent framework. The photos' numbers are examples, not requirements; no HELOC/borrowing feature was added. The photographs have not been committed to the repository.

Desktop keeps the picture beside the conversation while scrolling. Tap, hover or keyboard focus selects layer details; Enter/Space also activates a layer. Mobile stacks the diagram and conversation with reciprocal jump links. The original financial engines remain unchanged; there is no new API, external model call, provider route, database, persistent storage, framework or dependency.

## Founder acceptance walkthrough

1. Begin with goal discovery. Common suggestions include home purchase, education, travel, vehicle and retirement; enter any short custom name too. Answer one question at a time: name, target cost, separate money already saved. Review the target while entering savings, then confirm the fictional goal. Add another goal or continue. Remove a mistaken goal. Skip goals to start with financial basics.
2. Confirm the financial answers individually. Example: $8,500 take-home income, $4,500 necessary bills, $1,000 lifestyle extras, $30,000 emergency cash, $416,666.67 usable investments, $100,000 annual lifestyle goal, nine backup months, $2,000 monthly money set aside. Proposals do not change the picture until confirmed; review/edit previous answers in “Your answers.” Example assumptions remain labeled until confirmed.
3. Expect $5,500 spending out, $2,000 proposed monthly Safety, $0 investing, and $1,000 unassigned. Emergency cash covers 6.0 months at a reduced $5,000 budget; investments model 2.0 lifestyle months each year, not remaining portfolio lifetime. A $50,000 annual lifestyle goal gives 4.0 with cash runway unchanged.
4. Open “Explore a monthly plan.” Compare buffer-first, half-to-each and investment-first. The explanation states the trade-off rather than calling one universally best. Recommendations reuse existing reserve scenarios. Safety gets the selected share of monthly money set aside; remaining money funds other goals in the order entered up to each target, then investments. This priority is a transparent prototype proposal, not inferred suitability. Amounts can be changed.
5. For a custom “A music studio” goal of $6,000 with $1,000 already saved, choose half-to-each. Of $2,000 monthly, $1,000 goes to Safety and $1,000 to that goal, with no investing. Open “Adjust the proposed monthly amounts.” Reduce Safety to $500, then increase the goal to $1,500. Expect $2,000 proposed total and about four months to fund the goal, versus five at $1,000. Current cash/investment balances do not change. Increasing investments without freeing room is rejected. Reducing proposed contributions increases unassigned money immediately.
6. Toggle “What if my emergency savings reached the goal?” Model cash becomes the reserve target; future Safety contributions become zero. The available amount can fund other goals before investments. It does not release existing emergency cash or claim an achievement/transaction. Unchecking restores confirmed cash; changing this scenario or the split restores suggested amounts and replaces custom allocations.
7. Explore the three layers by mouse, touch and keyboard. Confirm income left, spending right, and separate Safety/investment branches. Other goals never become pyramid layers. The unassigned amount remains visible and is not automatically treated as savings. Lower income below spending: show a spending gap and no contribution capacity; linked changes are disclosed before confirmation.
8. Open assumptions for withdrawal and inflation. Withdrawal is money spent from investments, not an expected return. Volatility/expected return are explained but not simulated; no safety guarantee. Inflation changes only the disclosed 10-year spending illustration. Try desktop/mobile widths, reset and refresh. Record browser/device, exact fictional inputs, expected/observed result and a redacted screenshot on PR #30.

## Limits and honest labels

This is a deterministic guided script, not free-form AI or professional financial advice. Goal savings are separate earmarked cash; never count the same money as emergency cash or investments. A “retirement” goal here illustrates an earmark only, not an account/tax recommendation; investment-funded retirement remains the Work Optional model. Goal timing is a simple remaining-cost / constant-contribution illustration with no growth, inflation, interest, changing priorities or automatic goal rollover. No suggested contribution executes or persists.

The brief intake groups lifestyle extras together, retaining half in emergency spending. Necessary travel/minimum debt payments belong in bills. Planned purchases are zero in the underlying reserve engine; these optional goal earmarks are separate hypothetical destinations, not a substitute for planning mandatory upcoming bills. Debt rates, household circumstances and full financial suitability are not assessed. All three plans and user adjustments remain available. Confirmation may reduce contributions when income/spending edits reduce capacity; that linked change is shown first.

## Validation and remaining risks

Local gates: lint, TypeScript, **100 unit/API tests**, production build, formatting, secret scanning and production audit passed. Browser tests cover original journeys plus confirmed/custom goals, removal, capacity limits, unassigned totals, confirmation, correction/reset, keyboard/hover/tap and scenario toggling on desktop/mobile Chromium. **32 desktop/mobile Chromium browser tests passed, with no skips or failures in the final run.** Desktop/mobile screenshots were inspected; a line crossing a label was corrected and the plan controls were put behind progressive disclosure.

Initial iteration failures: an inherited reset assertion expected financial answers before the new goal-discovery step; updated to follow the new entry path. Type checking caught an unwired goal-removal callback; corrected before final checks. Final state checks also found an unfinished goal surviving reset and custom allocations surviving an income correction. Reset now clears the discovery step; confirming revised financial inputs clears custom allocations so reduced capacity cannot leave an unaffordable proposal. Both paths have browser regression coverage. No assertions or checks were disabled. Known development dependency advisory #24 remains; production audit has zero findings. No hosted, physical-device, Safari/Firefox, full accessibility, legal or independent security certification is claimed. Founder feedback is not research validation.
