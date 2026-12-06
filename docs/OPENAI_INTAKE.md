# OpenAI conversation (advisor chat)

Status: implemented behind a flag with mocked-transport tests. **Not yet verified against the live API.**

## What it does

When `OPENAI_INTAKE_ENABLED=true`, `OPENAI_API_KEY` is set and the person ticks the AI opt-in, the advisor chat (`/api/advisor`) sends each turn to OpenAI's Chat Completions API instead of Gemini. The older `/intake` page never uses OpenAI, because its consent text names Google.

Only the transport is new (`src/lib/intake/openai.ts`). It sends the same prompt and context that Gemini gets (`SYSTEM`, `modelContext`). Every reply then goes through the same checks in `fromModelReply` (`src/lib/intake/gemini.ts`):

- strict schema, plus the advice filter
- facts must quote the person's own words
- every number must match, in value and unit, something the person stated or the engine computed
- one question per turn, never repeating a question already answered
- the app's own deterministic lines

The model never computes figures, never creates action cards and never confirms facts. Replies are labeled `OpenAI · AI`.

## Configuration (server-only)

| Variable                | Default        | Meaning                                                                                             |
| ----------------------- | -------------- | --------------------------------------------------------------------------------------------------- |
| `OPENAI_INTAKE_ENABLED` | `false`        | Must be `true` to call OpenAI.                                                                      |
| `OPENAI_API_KEY`        | none           | Never expose it through a `NEXT_PUBLIC_` variable.                                                  |
| `OPENAI_MODEL`          | `gpt-5.4-nano` | Reasoning models (`gpt-5*`, `o*`) get `reasoning_effort: low`; other models get `temperature: 0.3`. |
| `OPENAI_MAX_CALLS`      | `150`          | Live calls per server process.                                                                      |
| `OPENAI_BUDGET_USD`     | `3`            | Estimated spend per server process. A call is refused when its worst case would exceed this limit.  |

Requests set `store: false`, `max_completion_tokens: 2048`, a 20 s timeout, no redirects and no retries. On top of these, the route allows one call at a time and 20 requests per minute.

The spend estimate uses the token counts in each response and the price table in `openai.ts`. A model missing from that table is priced high, so the limit errs on the safe side. These limits are in memory and reset when the server restarts, so also set a hard budget on the OpenAI project.

## Failures

Every failure falls back to the labeled local reply and logs a content-free reason; logs carry only token counts and allowlisted error codes. The failures covered are:

- missing consent or configuration
- 400, 401/403, 429 and other HTTP errors
- timeout or network error
- a cut-off or refused answer
- invalid JSON or the wrong format
- unsafe advice
- the call cap or spending limit

A message containing an `sk-…`-style key is refused before any provider call.

## Readability

OpenAI gets a short style addendum (`OPENAI_STYLE`): plain text, about 80 words, everyday words, no internal labels such as step statuses or field names. For every provider, the app also turns model markdown into plain text before the checks (emphasis removed, list items made sentences) and drops a lead-in ending in a colon when what it introduced was removed.

## Tests never call providers

`playwright.config.ts` starts its test server with OpenAI and Gemini forced off. That holds even when a developer's `.env.local` enables them, so browser tests never make paid calls. Unit tests stub `fetch`.

## Known gap (not OpenAI-specific)

Home savings stated with a pronoun ("we've saved $15,000 toward it") are not proposed as a home detail, in any mode. The home-detail reader needs the clause itself to name the home (Codex PR #57); the reply may restate the amount, but nothing is noted for review.
