# OpenAI conversation (advisor chat)

Status: implemented behind a flag with mocked-transport tests. **Not yet verified against the live API.**

## What it does

When `OPENAI_INTAKE_ENABLED=true`, `OPENAI_API_KEY` is set and the person ticks the **separate OpenAI opt-in**, the advisor chat (`/api/advisor`) sends each turn to OpenAI's Chat Completions API. OpenAI is the only live provider: Gemini was retired (DECISIONS F-23) and no route calls it. The older `/intake` page is local-only.

Only the transport is OpenAI-specific (`src/lib/intake/openai.ts`). The prompt and context (`SYSTEM`, `modelContext`) and every check live in `src/lib/intake/gemini.ts`, whose name is kept from history. Every reply then goes through the same checks in `fromModelReply` (`src/lib/intake/gemini.ts`):

- strict schema, plus the advice filter
- facts must quote the person's own words
- every number must match, in value and unit, something the person stated or the engine computed
- one question per turn, never repeating a question already answered
- the app's own deterministic lines

The model never computes figures, never creates action cards and never confirms facts. Replies are labeled `OpenAI · AI`.

## Consent

The OpenAI opt-in (`consent.openai`, sent as `openaiConsent`) is the only consent that lets a message reach a provider, and it requires the fictional-data agreement. The retired Gemini opt-in (`consent.provider`, `providerConsent`) is still accepted in saved sessions and requests so older ones load, but it is always cleared and never read. A session saved before the OpenAI opt-in existed loads with it off. The landing page offers the opt-in, and the chat has an OpenAI checkbox so a returning session can opt in or withdraw at any time; withdrawing stops future sending but cannot recall what was already sent. Without it, the chat keeps working with the labeled scripted or local advisor and sends nothing to any provider.

## Figures in OpenAI prose (private beta)

A correct number can still be attached to the wrong category ("eighty grand in emergency cash" when $80,000 is invested), and slang defeats any list of money words. So OpenAI prose carries **no numbers at all**: any acknowledgement or explanation sentence with a digit or a written number ("eighty", "twelve", "a hundred") is withheld, whatever word follows it (logged as `model_figure`), and the prompt tells the model not to write figures. When a turn notes amounts, the model's acknowledgement is replaced by the app's own restatement of those notes, written from the validated facts ("New notes awaiting your confirmation: Emergency cash: $12,000; Usable investments: $80,000"). Number-free acknowledgements, explanations and the app's follow-up question are kept. Every figure the person sees comes from quoted notes, confirmed facts or engine outputs. Residual limit: a number-free comparison ("more in cash than invested") is not checked against the facts.

## Goals

A goal proposed by OpenAI carries the app's own label for its kind (`Home purchase`, `Retirement`, `Education`, `Travel`, `Vehicle`, `Personal goal`), never the model's wording. A target amount is kept only when it is quoted in the goal's own single clause; an amount from another sentence or clause ("I want to buy a home. I have $80,000 invested.") or one this turn already notes as a balance, income or spending figure leaves the goal with its target unknown, to be asked for. The same rule applies to the local advisor.

## Other endpoints

`/api/conversation` (the older discovery demo) is local-only: its former AI follow-up and its `AI_FOLLOWUP_ENABLED`, `AI_API_KEY` and `aiConsent` settings were removed and have no effect. `/api/intake` is local-only. OpenAI requests come only from `/api/advisor`.

## Configuration (server-only)

| Variable                         | Default        | Meaning                                                                                                                                                                                 |
| -------------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENAI_INTAKE_ENABLED`          | `false`        | Must be `true` to call OpenAI.                                                                                                                                                          |
| `OPENAI_HOSTED_ACCESS_CONFIRMED` | unset          | On a deployment (`VERCEL` set or `NODE_ENV=production`) OpenAI stays off unless this is `true`. Set it only after host access protection and an OpenAI project hard limit are verified. |
| `OPENAI_API_KEY`                 | none           | Never expose it through a `NEXT_PUBLIC_` variable.                                                                                                                                      |
| `OPENAI_MODEL`                   | `gpt-5.4-nano` | Reasoning models (`gpt-5*`, `o*`) get `reasoning_effort: low`; other models get `temperature: 0.3`.                                                                                     |
| `OPENAI_MAX_CALLS`               | `150`          | Live calls per server process.                                                                                                                                                          |
| `OPENAI_BUDGET_USD`              | `3`            | Estimated spend per server process. A call is refused when its worst case would exceed this limit.                                                                                      |

Requests set `store: false`, `max_completion_tokens: 2048`, a 20 s timeout, no redirects and no retries. On top of these, the route allows one call at a time and 20 requests per minute.

Before each call, its worst case must fit the remaining budget: the system prompt, the context and the structured-output schema (OpenAI bills it as input) at three characters per token, plus all 2,048 output tokens. After each call, the estimate uses the token counts in the response and the price table in `openai.ts` (`gpt-5.4-nano`: $0.20 input / $1.25 output per 1M tokens, checked against OpenAI's pricing page in December 2026). A model missing from that table is priced high, so the limit errs on the safe side.

**Limits of these counters.** They live in one server process's memory. A restart, a `next dev` hot reload or a new serverless instance starts again at zero, and parallel instances each get the full allowance. They are a local safety net, not a budget. The enforceable cap is a hard spending limit on the OpenAI project, which is why deployments also need `OPENAI_HOSTED_ACCESS_CONFIRMED`.

## Failures

Every failure falls back to the labeled local reply and logs a content-free reason; logs carry only token counts and allowlisted error codes. The failures covered are:

- missing consent or configuration
- 400, 401/403, 429 and other HTTP errors
- timeout or network error
- a cut-off or refused answer
- invalid JSON or the wrong format
- unsafe advice
- the call cap or spending limit

Credentials: the shared detector in `src/lib/profile/facts.ts` recognizes OpenAI keys (`sk-…`, `sk-proj-…`, `sk-svcacct-…`, `sk-admin-…`) alongside Google keys and account numbers. The chat redacts them before sending, the saved transcript stores only the redacted text, and the server still refuses any unredacted key before a provider call, so a key typed by mistake never reaches OpenAI, never persists and does not block later turns.

## Readability

OpenAI gets a short style addendum (`OPENAI_STYLE`): plain text, about 80 words, everyday words, no internal labels such as step statuses or field names. For every provider, the app also turns model markdown into plain text before the checks (emphasis removed, list items made sentences) and drops a lead-in ending in a colon when what it introduced was removed.

## Tests never call providers

`playwright.config.ts` starts its test server with OpenAI and Gemini forced off. That holds even when a developer's `.env.local` enables them, so browser tests never make paid calls. Unit tests stub `fetch`.

## Known gap (not OpenAI-specific)

Home savings stated with a pronoun ("we've saved $15,000 toward it") are not proposed as a home detail, in any mode. The home-detail reader needs the clause itself to name the home (Codex PR #57); the reply may restate the amount, but nothing is noted for review.
