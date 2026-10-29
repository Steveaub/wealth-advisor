# Current implementation status

**Active work:** `feat/a002-foundation-unified-profile` (Assignment 002), based on `fix/conversational-intake-reliability` @ `f70cd3f`. Nothing is merged into `main`; the earlier stacked PRs remain open and unchanged. The architecture audit that scoped this work is summarized in the PR description.

Assignment 002 adds:

- A default-deny provider network policy; SnapTrade (real-account host) is off unless explicitly enabled, never in production, CI or tests. Unit tests cannot reach the network. See [INTEGRATIONS.md](INTEGRATIONS.md).
- A unified, source-aware financial fact model and deterministic resolver. See [FINANCIAL_PROFILE.md](FINANCIAL_PROFILE.md).
- Engine corrections: separately reported debt payments, one versioned assumption set. See [FINANCIAL_RULES.md](FINANCIAL_RULES.md).

Unchanged: the three user experiences (`/`, `/prototype`, `/intake`), provider adapters' read behavior, AI providers, and the absence of authentication, persistence and live connections. The UI does not yet show preliminary/confirmed basis or confirmation needs.

Earlier documents ([RELEASE_CANDIDATE.md](RELEASE_CANDIDATE.md), [CONVERSATION_FIRST_PROTOTYPE.md](CONVERSATION_FIRST_PROTOTYPE.md), [PR_DRAFTS.md](PR_DRAFTS.md) and the Gemini historical review) describe their own snapshots and test counts.
