# AI development workflow (Issue #35)

GitHub is the only hand-off channel between agents. No chat-to-chat relay, no orchestration service, no automatic merges.

| Role | Does | Through |
|---|---|---|
| Founder | Approves specs, fixes and merges | Labels, `@claude` comments, merge button |
| ChatGPT | Writes handoff issues, reads PR state, reconciles findings | ChatGPT GitHub connector (acting as the founder) |
| Claude Code | Implements one approved handoff per PR; applies approved fixes | `claude-implement.yml`, `claude-remediate.yml` |
| Codex | Independent correctness/security review | Codex code review (ChatGPT settings) + `## Code Review Rules` in `AGENTS.md` |
| Antigravity | Independent architecture/integration/UX review, read-only | `antigravity-review.yml` |

## Flow

1. **Send this to Claude** — ChatGPT creates an issue in the handoff format below, authored by the founder, with the `ready-for-claude` label.
2. `claude-implement.yml` preflight (no AI secrets) checks: the founder applied the label, the founder wrote the issue, required sections are present, approval is ticked, the base branch exists **and its head still equals the approved SHA**, no other Claude task is running, and no PR exists for this issue. Otherwise it comments the reason, labels `claude-blocked`, and stops.
3. Claude checks out the approved SHA, works on `claude/issue-<n>-<slug>`, runs the tests, pushes only that branch, and opens a PR against the approved base. The issue is labeled `claude-pr-open` with a link.
4. Codex reviews the PR automatically. The founder (or ChatGPT on their behalf) comments `/antigravity-review` for the Antigravity review. `Quality gates` results are posted as a digest comment.
5. **Check the current PR** — ChatGPT reads the PR body, reviews and comments (markers below) and gives the founder a decision table.
6. **Send fix to Claude** — the founder approves specific findings; ChatGPT posts `@claude` on the PR with those IDs. Claude pushes fixes to the same PR.
7. Founder merges manually.

### Label lifecycle

`ready-for-claude` (approval) → `claude-in-progress` → `claude-pr-open` or `claude-blocked`. To retry a blocked handoff, fix the issue and re-apply `ready-for-claude`.

## Handoff issue format

The issue form `.github/ISSUE_TEMPLATE/claude-handoff.yml` produces this. ChatGPT must use these exact `###` headings:

```markdown
### Approved specification
<scoped change, user outcome, linked issue>

### Approved base branch
<branch, e.g. feat/a002-foundation-unified-profile — never assume main>

### Approved base SHA
<current head commit of that branch, 7-40 hex chars>

### Linked decisions and docs
### Out of scope
### Security and financial constraints
### Required tests
### Acceptance criteria
<observable criteria>

### Founder approval
- [x] I approve this specification for implementation by Claude Code.
```

## ChatGPT project instructions (paste into the ChatGPT project)

> Repository: `Steveaub/wealth-advisor`. GitHub is the source of truth; read `docs/AI_WORKFLOW.md` there.
>
> **"Send this to Claude"**: summarize the agreed spec and confirm it with me. Look up the current head commit SHA of the base branch I approved (ask me if no base branch is clear; never assume `main`). Create a GitHub issue titled `[Claude] <summary>` using the exact headings in the handoff format, tick the Founder approval box, and add the label `ready-for-claude`. If you cannot add the label, tell me to add it or run the "Claude implement" workflow with the issue number. Never include credentials, account numbers or real financial data.
>
> **"Check the current PR"**: fetch the PR fresh from GitHub: its body, Codex review comments, comments containing `ai-review:antigravity`, `ai-workflow:check-digest` and `ai-workflow:claude-*`, and the linked issue. Only use findings for the PR's current head commit. Give me a table: ID, reviewer, severity, finding, evidence, your assessment (agree / disagree / needs decision), recommended action. List tests that passed or failed. Do not recommend merging with open critical or high findings.
>
> **"Send fix to Claude"**: after I approve specific findings, post one PR comment starting with `@claude` that lists the approved finding IDs and exact instructions, and says which findings to ignore. Never post `@claude` without my approval.

### Machine-readable markers

| Marker (HTML comment) | Where | Meaning |
|---|---|---|
| `ai-workflow:claude-started` / `claude-finished` / `claude-preflight` | Handoff issue | Run status |
| `ai-workflow:claude-pr issue=<n> base=<sha>` | PR body | Approved issue and baseline |
| `ai-review:antigravity sha=<sha>` | PR comment | Antigravity findings for that commit (IDs `AG-n`) |
| `ai-workflow:check-digest sha=<sha>` | PR comment | `Quality gates` results for that commit |

## Safety model

- **Who can trigger:** only `github.repository_owner`. Issue, comment and dispatch workflows always run from the default branch, so a branch cannot weaken the gates. Bots (Codex, Antigravity output, Claude itself) cannot trigger Claude, so review/fix loops cannot form.
- **Duplicates and concurrency:** labels make the preflight idempotent; one Claude implementation runs at a time repo-wide; per-issue/per-PR concurrency groups queue rather than run in parallel.
- **Budgets:** `--max-turns` (repo variable `CLAUDE_MAX_TURNS`, default 80) and job timeouts (60 min implement, 45 min remediate, 20 min review). Antigravity is capped by model calls and tokens.
- **Least privilege:** workflows default to `permissions: {}`; each job grants only what it needs. Claude has no web access, may push only its own work branch, and can open a PR only with the approved base. The Antigravity agent can only view/list/search files in the PR checkout; commands, edits and network tools are denied, and paths outside the checkout are blocked. Output is scanned to redact key patterns.
- **Credentials:** GitHub Actions secrets only (`CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`). Claude uses the Claude GitHub App's short-lived token, which is revoked after each run.
- **Known limit:** Claude runs the repository's own test scripts. A handoff is trusted code input; only the founder can approve one.
- **No merges:** nothing here merges. Protect `main` (and active integration branches) with a branch rule requiring a PR.

## Founder setup checklist

1. Install the Claude GitHub App on this repository: <https://github.com/apps/claude>.
2. Add one Anthropic credential as a repository secret (Settings → Secrets and variables → Actions → New repository secret):
   - Claude subscription: run `claude setup-token` locally, store the output as `CLAUDE_CODE_OAUTH_TOKEN`; or
   - API billing: store a Console key as `ANTHROPIC_API_KEY`.
3. Codex: connect the repository to Codex, open <https://chatgpt.com/settings/code-review>, choose `Steveaub/wealth-advisor`, turn on **Automatic review**, and check **Personal preferences → Automatic review / Review trigger**.
4. Antigravity: create a Gemini API key in Google AI Studio and store it as the `GEMINI_API_KEY` repository secret. Optional variable `ANTIGRAVITY_MODEL`.
5. Optional repository variables: `CLAUDE_MODEL`, `CLAUDE_MAX_TURNS`.

## Enabling automatic Antigravity reviews later

After several on-demand reviews look useful, add an automatic trigger only from a trusted context, e.g. a `/antigravity-review` comment posted by the Claude workflow, or a `pull_request_target` trigger limited to same-repository `claude/*` heads. Never check out PR code into the workspace root or run it in the job that holds `GEMINI_API_KEY`.

## Testing

```bash
node --test .github/scripts/claude-preflight.test.cjs
```

Dry runs use the `automation/dry-run` branch, so product branches are never touched by tests.
