# Fictional demo validation — W-007

The integrated RC validates the existing core demo plus bounded conversation and the factual data notice. Default conversation is an explicitly labeled deterministic fallback; optional external AI remains disabled/unverified. No real accounts, billing, notifications or money movement are enabled. See [RELEASE_CANDIDATE.md](RELEASE_CANDIDATE.md) for current results and dependency provenance.

## Reproduce from a clean checkout

Use Node 24 and the committed lockfile. No API credentials are required.

```bash
npm ci
npm run check
npx playwright install --with-deps chromium
npm run test:e2e
```

`check` runs lint, TypeScript, unit tests and the production build. Browser tests start that production build on port 3000 and refuse to reuse an existing server. Stop other processes using that port first. Desktop Chrome and Pixel 7 viewport projects run the same critical paths. Chromium is the tested engine; this is not evidence of Safari, Firefox or physical-device compatibility.

## Acceptance walkthrough

1. Open `/`. The page must identify fictional data. Choose the commission persona: eligible investments of about $416,667 and $100,000 annual spending at 4% produce about **2.0 funded lifestyle months each year**. Separate emergency cash runway is **6.0 months**.
2. In Discover, change desired annual lifestyle to $50,000 and explicitly save. Your Freedom shows **4.0 funded months** while cash runway remains **6.0**. Your Pyramid keeps the $30,000 designated cash reserve separate and shows a $5,000 monthly emergency budget.
3. In Your Plan, compare the three contribution scenarios. Select a plan, mark the action complete, refresh, and verify completion persists for this browser tab's session. Delete the action. These are user-reported planning states; no institution receives an instruction.
4. The simulated income check-in requires its checkbox. A single lower paycheck must not be labeled proof of distress; withdrawing consent hides the simulation.
5. In Discover, empty and zero spending are rejected without replacing the last valid model. Very large 10-year projections show a supported-range message and preserve usable navigation/reset.
6. In Connections, loading fixtures requires consent. Unreviewed brokerage classification blocks applying balances. After explicit review, holdings are not added to account balances a second time. Disconnecting a source removes it from the preview; deleting the import clears the fixture rows and consent.
7. Reclassifying the fictional $30,000 emergency account as investments produces about **2.1 funded months** and **0.0 cash runway**, never both. Reset returns to **2.0/6.0**.
8. Repeat on desktop and mobile widths. All five views must fit the viewport, retain the page heading, and expose focusable controls. This basic keyboard/layout check is not a complete accessibility audit; manually review focus order, contrast and assistive-technology behavior before release.

Also verify conversation consent, accepted/corrected/deleted self-report evidence, clearing an in-flight request, and the `/privacy` demo-data notice. The RC has 24 desktop/mobile browser checks; the original #27 validation slice had 18.

The unit suites remain the source of numerical edge-case coverage. Browser checks verify that users see and can operate the integrated workflow.

## Deployment status and remaining release work

No hosted deployment or public URL is created by this PR. A passing build and GitHub CI do not prove a deployment is live. For a candidate preview, configure a reviewed Node-compatible Next.js host with `npm ci` and `npm run build`; use no provider secrets for this fictional-only build. Apply any reviewed release-gate documentation before inviting testers.

Before sharing a preview: verify its actual URL over HTTPS on desktop and mobile; check reset, fictional notices, model assumptions and account disconnection; review the demo's data notice and host logging; confirm no secret values or real financial records are in assets, logs or fixtures. Record the URL, commit, date and observed results. Hosting choice, public release and any later real-account pilot require their own configuration and review. This document is developer guidance, not a customer privacy notice.

Dependency advisory #24 is tracked separately. This work does not fix or suppress that advisory or claim a security audit.
