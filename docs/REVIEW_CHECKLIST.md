# Implementation handoff and review

Use an isolated development branch and explicit file ownership. A cloud task is already isolated; create worktrees only when the user explicitly requests them. Coordinate shared contracts before parallel changes. Preserve existing work, integrate commits deliberately, and require founder merge approval.

For each issue/PR, record its user outcome, verified GitHub issue number, dependencies, changed modules, assumptions, tests with actual results, financial/privacy impact and updated docs. Scope issue PRs narrowly. If an integration branch crosses issues, break it into dependency-ordered review slices after confirming issue bodies; do not guess issue numbers from backlog W-identifiers.

Reviewers should verify:

- Dollar inputs convert to validated integer cents; display rounding never becomes transfer math. Golden financial examples and zero/overflow handling pass.
- Emergency cash and portfolio-funded lifestyle stay separate. Withdrawal rates are assumptions; no guaranteed investment result or invented amount.
- Scenarios protect known obligations and explain inconsistent surplus. Actions remain selections/self-reported completion, never claimed executions.
- Claims keep source/evidence/confidence, corrections require review, and clearing cannot restore an in-flight note.
- Provider imports are read-only, owned, consented, timestamped, classified and deduplicated; no secret reaches a browser, model prompt or log.
- Actual provider/model/host validation is distinguished from mocks and local browser tests. Real-account gates remain closed.
- Clean lockfile install, lint, typecheck, unit tests, production build and desktop/mobile acceptance run; no silent zero-test or skipped checks are presented as passes.

## Executed automated checks

Gitleaks 8.30.1 was installed from the official `gitleaks/gitleaks` release after SHA256 verification. `npm run check:secrets` scans local Git refs and nonignored tracked/untracked source into a temporary snapshot, skips symlink targets, redacts findings fully and stores reports outside the repository. Ignored credentials/dependencies/generated outputs are not treated as source. CI downloads the same pinned official asset and verifies checksum before execution. A zero-result pattern scan is not a proof that no secret format or vulnerability exists.

`npm audit --omit=dev` reports zero current production findings. Full `npm audit` reports one unpatched HIGH braces advisory through the development ESLint-config chain (five affected dependency entries). Track #24, inspect CI/developer exposure and rerun after an upstream fix; do not force an incompatible major downgrade or describe the full audit as passing.
