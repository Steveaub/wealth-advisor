# Wealth Advisor (working title)

An AI-assisted personal-finance product that translates financial information into time, freedom, practical decisions, and lasting follow-through.

**Status:** Pre-MVP planning. No deployed application, account connectivity, regulated advice capability, or money movement is implied by this repository.
**Immediate milestone:** YC application due November 2, 2026. **Long-term goal:** Build a sustainable, independent company.

## Product thesis

The math and many standard recommendations of financial planning are familiar. Translating those recommendations into personally meaningful decisions and sustained behavior is harder. Our working hypothesis: a context-aware financial advisor that measures freedom in **months of annual lifestyle funded by an investment portfolio**, learns carefully from conversation and observed financial behavior, and helps users act will create greater value than a conventional financial dashboard.

## Start here

1. [Master product requirements](docs/MASTER_PRD.md) — founder vision, users, feature catalog, open questions.
2. [November MVP specification](docs/MVP_SPEC.md) — proposed build scope and acceptance criteria.
3. [Financial calculation rules](docs/FINANCIAL_RULES.md) — definitions, assumptions, test cases, warnings.
4. [Architecture](docs/ARCHITECTURE.md) — proposed stack, data flow, trust boundaries.
5. [Decision log](docs/DECISIONS.md) — founder-confirmed preferences vs proposals.
6. [Sprint backlog](docs/SPRINT_BACKLOG.md) — issues to create and order of work.
7. [Agent instructions](AGENTS.md) and [Claude instructions](CLAUDE.md).

## Working agreement

- Do not confuse an idea, specification, implemented feature, test result, and production capability.
- Plan quickly; ship working vertical slices; test math deterministically; collect evidence from real users.
- Use branches and pull requests; tests and founder acceptance before merging.
- Never commit credentials, bank data, unredacted conversations, or personal financial records.
- Treat legal/compliance review as a launch prerequisite for individualized investment recommendations and money movement.

## Proposed next steps

Initialize a Next.js/TypeScript app; first implement the **Freedom Metric** with seeded fictional data, then emergency-fund and pyramid calculators, conversational onboarding and action-plan workflow. See `docs/MVP_SPEC.md`.

**License:** Undecided. Do not add an open-source license without founder approval.
