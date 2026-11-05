# Private founder evaluation — PR #29

The existing fictional-data RC is sufficient for local founder evaluation. No application redesign, additional integration PR, main merge or financial credentials are needed. The remaining hosted-preview prerequisites are access protection, founder hosting authorization, and checking the actual deployment. See [release evidence and limitations](RELEASE_CANDIDATE.md) and [deployment conventions](DEPLOYMENT.md).

## Open the application

**Smallest path: run locally on your own machine.** With Git, Node 24 and npm installed:

```bash
git clone --branch release/fictional-demo-rc https://github.com/Steveaub/wealth-advisor.git
cd wealth-advisor
npm ci
npm run build
npm exec next start --hostname 127.0.0.1 --port 3000
```

Open port 3000 on that machine in your browser. Binding to loopback avoids exposing the default `npm run start` listener on the local network. Keep all API credentials absent and AI disabled (the default). Stop with Ctrl-C. Use fictional inputs only. This requires no merge or hosted-deployment approval.

**For a hosted private preview:** authorize an existing Node 24/Next.js host/project and invited founder identities. Deploy the PR branch directly, recording its reviewed commit; do not merge main. Use `npm ci` and `npm run build`, the host's Next.js runtime, and mandatory host-level access protection for all routes and aliases. Set `AI_FOLLOWUP_ENABLED=false` and exact HTTPS `APP_ORIGIN` without trailing slash; omit model and financial-provider credentials. No database is needed. Verify signed-out/incognito access is denied, then sign in and test the checklist below. Verify the host's logs/retention against `/privacy` and record the URL, commit, date and results before inviting anyone else. Do not purchase access protection or deploy publicly without separate approval.

## Founder acceptance checklist (about 15 minutes)

- [ ] Confirm the fictional-data notice. Select the commission persona. On Your Freedom, expect **2.0 funded lifestyle months each year**, separate from **6.0 months emergency cash runway**. Open “How the model works & what it leaves out”: $416,666.67 × 4% ÷ ($100,000 / 12) ≈ 2.0; cash $30,000 ÷ reduced monthly budget $5,000 = 6.0. The 4% assumption is not guaranteed safe withdrawal or investment return.
- [ ] Follow “Explore your assumptions” to Discover. Change desired annual lifestyle to $50,000 and save explicitly. Return to Your Freedom: expect **4.0** funded months and unchanged **6.0** cash months. Try current/desired lifestyle and the 10-year spending scenario: only spending compounds there; the portfolio is held constant. Reset before subsequent numerical checks.
- [ ] In Your Pyramid, confirm emergency cash is separate from investments and inspect the reduced spending budget. In Your Plan, compare all three scenarios, choose one, and verify alternatives remain available. Mark complete and refresh: completion is self-reported, session-only, and never executed. Numeric edits reset on refresh; a saved action from custom inputs must warn that those inputs were not retained. Delete the action.
- [ ] Try the optional lower-paycheck simulation: it requires consent and must identify itself as simulated. Nothing monitors accounts or sends notifications.
- [ ] In Discover, use a fictional chat example such as “I dined out more after a promotion.” Consent is required. Expect the deterministic-demo label, not a claim of live AI. Accept, correct, delete and clear a self-reported note. Notes do not silently change financial inputs.
- [ ] In Connections, consent to fictional fixtures, review classifications and included/excluded amounts, then apply reviewed balances. Investments must not double-count holdings. Reclassify the $30,000 emergency account as investment: expect approximately **2.1** funded months and **0.0** cash months. Disconnect/delete the import; reset restores **2.0/6.0**. No institution is connected.
- [ ] Repeat essential navigation and save/choose/reset on a phone-sized viewport and with keyboard focus. Open “Demo data & limitations.” Do not enter real account numbers, credentials or personal financial details.

## Feedback and decisions needed

Report feedback on [PR #29](https://github.com/Steveaub/wealth-advisor/pull/29) or a repository issue: commit, browser/device, view, exact fictional inputs, steps, expected versus observed behavior, and a redacted screenshot if helpful. Distinguish incorrect calculations/blocked actions from wording suggestions. Record pass/fail for each checklist item; automated Chromium checks do not replace founder judgment or physical-device/accessibility review.

Founder inputs: (1) local-only evaluation or explicit authorization for an existing private hosting project and invitees, (2) a genuine support/contact route before inviting testers, and (3) review of actual hosting retention and the known development dependency advisory [#24](https://github.com/Steveaub/wealth-advisor/issues/24). No support email or hosting entitlement has been invented. Main merge and public launch remain separate approvals. Real accounts, external AI, billing and financial execution are outside this preview.

The RC has passing lint, types, 91 unit/API tests, production build, 24 desktop/mobile Chromium tests, secret scanning and production dependency audit. The full development dependency audit remains non-clean: five HIGH entries for one unpatched lint-tool advisory (#24). Provider/model calls, hosted protection, hosted headers, Safari/Firefox, physical devices and a complete accessibility audit remain unverified. No hosted deployment has been performed.
