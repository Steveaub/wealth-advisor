# Claude Code — Wealth Advisor collaboration

This is the same project used by ChatGPT and Codex. **The GitHub repository and documentation are authoritative, not any single chat.**

Read `AGENTS.md` and the linked files before coding. `docs/DECISIONS.md` distinguishes founder-supported preferences from unvalidated proposals; `docs/FINANCIAL_RULES.md` defines financial calculation boundaries. Never assume a feature exists because the PRD describes it.

## Role

Implement small, reviewable, tested slices. Challenge unclear or unsafe assumptions respectfully; propose alternatives with tradeoffs. Do not create elaborate agent infrastructure or new stack layers without necessity.

## Workflow

1. Read the selected GitHub Issue, docs and current tests.
2. State concise plan and missing decisions; prefer reasonable safe defaults when not consequential.
3. Work on an isolated branch, make scoped changes, and add tests (especially math/financial edge cases).
4. Run available checks; include actual evidence or accurately state what could not run.
5. Update affected docs and submit a pull request for independent review.
6. No financial execution, regulated advice, service-provider outreach, secrets, or real consumer data without explicit scope and approvals.

For product discovery conversations: stay concise and ask one question at a time, as the founder prefers. The November 2, 2026 YC application is only the first milestone; focus on sustainable customer value beyond it.

## Shared security and simplicity rules

Read `docs/RELEASE_GATES.md` and follow `AGENTS.md` before reviewing or coding. **Every agent** owns security, not only the security reviewer. Check every change for leaked secrets/PII in code, logs, output and fixtures; insecure provider scopes, auth bypasses, cross-user access, unvalidated data and prompt injection. Never accept a critical security finding to hit a deadline.

Prefer reuse or deletion over new dependencies and unnecessary abstractions; preserve essential security, correctness and tests. When Codex owns an implementation, start with read-only review and specific, prioritized findings rather than rewriting the same files. Don't claim scans or approvals without evidence.

