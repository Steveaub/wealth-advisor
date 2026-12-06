import { z } from 'zod';
import type { IntakeRequest, IntakeResponse } from './contracts';
import { localDiscovery } from './discovery';
import {
  fallback,
  fromModelReply,
  modelContext,
  providerErrorSummary,
  providerExtracted,
  SYSTEM,
} from './gemini';
import { readText } from './http';

/**
 * OpenAI as the conversational voice. Only the transport lives here: the prompt, the context
 * and every check on the reply (schema, advice filter, grounded numbers, one question, the
 * app's own lines) are shared with the Gemini path in `fromModelReply`. Server-only.
 */
export const OPENAI_ENDPOINT = 'https://api.openai.com/v1/chat/completions';
export const DEFAULT_OPENAI_MODEL = 'gpt-5.4-nano';
export const MAX_OUTPUT_TOKENS = 2048;
const FAILURE_NOTICE = 'Local fallback; no retry.';

/**
 * Style rules added for OpenAI only (the shared prompt and its checks are unchanged): short,
 * plain-text replies in everyday words. Every reply is still checked sentence by sentence.
 */
export const OPENAI_STYLE = `Style for this chat:
- Plain text only: no markdown, bold, italics, headings, bullet points or numbered lists. Write short sentences instead of a list, and never end a sentence with a colon.
- Be brief: acknowledgement one short sentence; explanation at most three short sentences; about 80 words in total. Do not repeat what the person just said back at length.
- Use everyday words. Never mention internal labels or data names from the context, such as step status names ("blocked", "pending", "accepted"), "basis", "preliminary", field names, "advisorContext", "the app's state" or "profile". Say what is missing or unconfirmed in plain words, for example "until you share your monthly bills".
- Avoid numbers in explanation unless the person stated them or they appear in the context; describe order and size in words ("first", "the larger cost").`;
const OPENAI_SYSTEM = `${SYSTEM}\n\n${OPENAI_STYLE}`;

/** USD per 1M tokens [input, output], from OpenAI's public pricing page (December 2026). */
const PRICES: Record<string, [number, number]> = {
  'gpt-5.4-nano': [0.2, 1.25],
  'gpt-4.1-mini': [0.4, 1.6],
  'gpt-4.1-nano': [0.1, 0.4],
  'gpt-4o-mini': [0.15, 0.6],
};
/** An unlisted model is costed high, so the spending limit errs on the safe side. */
const UNKNOWN_PRICE: [number, number] = [5, 20];

const bounded = (name: string, fallbackValue: number, min: number, max: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= min && n <= max ? n : fallbackValue;
};
export const openaiModel = () => {
  const m = process.env.OPENAI_MODEL?.trim();
  return m && /^[a-z0-9][a-z0-9.-]{1,63}$/.test(m) ? m : DEFAULT_OPENAI_MODEL;
};
/** Live calls per server process: 150 unless OPENAI_MAX_CALLS sets a whole number 1–1000. */
export const openaiMaxCalls = () => Math.floor(bounded('OPENAI_MAX_CALLS', 150, 1, 1000));
/** Estimated spend per server process, in USD: 3 unless OPENAI_BUDGET_USD sets 0.01–50. */
export const openaiBudgetUsd = () => bounded('OPENAI_BUDGET_USD', 3, 0.01, 50);
export const openaiEnabled = () =>
  process.env.OPENAI_INTAKE_ENABLED === 'true' && Boolean(process.env.OPENAI_API_KEY);

let spentUsd = 0;
/** Estimated USD spent by this process (in memory; a restart resets it). */
export const openaiSpentUsd = () => spentUsd;
export const resetOpenAISpendForTests = () => {
  spentUsd = 0;
};
export function costUsd(model: string, inputTokens: number, outputTokens: number): number {
  const [input, output] = PRICES[model] ?? UNKNOWN_PRICE;
  return (inputTokens * input + outputTokens * output) / 1_000_000;
}

type JsonSchema = { [key: string]: unknown };
const isObject = (v: unknown): v is JsonSchema =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
/**
 * The reply schema for OpenAI strict structured output: the same shape the app checks with
 * zod, without the keywords strict mode does not accept (`$schema` and length or item bounds).
 * Those bounds are still enforced on every reply by the app's own schema.
 */
export function openaiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(openaiSchema);
  if (!isObject(schema)) return schema;
  const out = Object.fromEntries(
    Object.entries(schema)
      .filter(
        ([key]) => !['$schema', 'maxLength', 'minLength', 'maxItems', 'minItems'].includes(key),
      )
      .map(([key, value]) => [key, openaiSchema(value)]),
  );
  // Strict mode drops the bounds, so the model is told them; a reply over them still fails.
  const limit =
    typeof schema.type === 'string' && typeof schema.maxLength === 'number'
      ? `At most ${schema.maxLength} characters.`
      : typeof schema.type === 'string' && typeof schema.maxItems === 'number'
        ? `At most ${schema.maxItems} items.`
        : '';
  if (limit)
    out.description = typeof out.description === 'string' ? `${out.description} ${limit}` : limit;
  return out;
}
export const OPENAI_RESPONSE_SCHEMA = openaiSchema(z.toJSONSchema(providerExtracted));

/** Reasoning models take an effort level instead of a temperature. */
const reasoning = (model: string) => /^(gpt-5|o\d)/.test(model);

export async function converseOpenAI(
  input: IntakeRequest,
  signal?: AbortSignal,
): Promise<IntakeResponse> {
  if (!input.providerConsent)
    return localDiscovery(
      input,
      'Local mode: provider consent is off. No message sent to OpenAI.',
      'no_provider_consent',
    );
  const key = process.env.OPENAI_API_KEY;
  if (!openaiEnabled() || !key)
    return localDiscovery(
      input,
      'Local mode: OpenAI is not configured. No message sent to OpenAI.',
      'not_configured',
    );
  const model = openaiModel();
  const user = JSON.stringify(modelContext(input));
  // Worst case for this call (about 3 characters per token, every output token used) must fit.
  const worstCase = costUsd(
    model,
    Math.ceil((OPENAI_SYSTEM.length + user.length) / 3),
    MAX_OUTPUT_TOKENS,
  );
  if (spentUsd + worstCase > openaiBudgetUsd())
    return fallback(
      input,
      'budget_cap',
      `This server reached its OpenAI spending limit. Local fallback; no message sent to OpenAI.`,
    );

  let response: Response;
  try {
    response = await fetch(OPENAI_ENDPOINT, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.any([AbortSignal.timeout(20000), ...(signal ? [signal] : [])]),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: OPENAI_SYSTEM },
          { role: 'user', content: user },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: { name: 'advisor_turn', strict: true, schema: OPENAI_RESPONSE_SCHEMA },
        },
        max_completion_tokens: MAX_OUTPUT_TOKENS,
        store: false,
        ...(reasoning(model) ? { reasoning_effort: 'low' } : { temperature: 0.3 }),
      }),
    });
  } catch (e) {
    const timeout = e instanceof Error && ['TimeoutError', 'AbortError'].includes(e.name);
    // The request may have reached OpenAI: count the worst case.
    if (timeout) spentUsd += worstCase;
    return fallback(
      input,
      timeout ? 'timeout' : 'network',
      `OpenAI ${timeout ? 'timed out' : 'could not be reached'}. ${FAILURE_NOTICE}`,
    );
  }
  if (!response.ok) {
    const detail = await providerErrorSummary(response, 'openai');
    if (response.status === 429)
      return fallback(
        input,
        'rate_limited',
        `OpenAI rate or quota limit reached. ${FAILURE_NOTICE}`,
        detail,
      );
    if (response.status === 400)
      return fallback(
        input,
        'bad_request',
        `OpenAI rejected the request. ${FAILURE_NOTICE}`,
        detail,
      );
    if (response.status === 401 || response.status === 403)
      return fallback(
        input,
        'auth_rejected',
        `OpenAI did not accept the server credential. ${FAILURE_NOTICE}`,
        detail,
      );
    return fallback(input, 'http_error', `OpenAI request failed. ${FAILURE_NOTICE}`, detail);
  }
  let json: unknown;
  try {
    let envelope;
    try {
      envelope = JSON.parse(await readText(response.body, 64000, 20000));
    } catch (e) {
      spentUsd += worstCase;
      return e instanceof Error && e.message === 'TIMEOUT'
        ? fallback(input, 'timeout', `OpenAI timed out. ${FAILURE_NOTICE}`)
        : fallback(input, 'invalid_json', `OpenAI returned unusable output. ${FAILURE_NOTICE}`);
    }
    const usage = envelope?.usage;
    const inputTokens = Number(usage?.prompt_tokens);
    const outputTokens = Number(usage?.completion_tokens);
    spentUsd +=
      Number.isFinite(inputTokens) && Number.isFinite(outputTokens)
        ? costUsd(model, inputTokens, outputTokens)
        : worstCase;
    // Token counts only: never content.
    console.info(
      `[intake] openai usage: in=${Number.isFinite(inputTokens) ? inputTokens : '?'} out=${Number.isFinite(outputTokens) ? outputTokens : '?'} spent≈$${spentUsd.toFixed(4)}`,
    );
    const choice = envelope?.choices?.[0];
    if (choice?.message?.refusal)
      return fallback(input, 'incomplete', `OpenAI declined to answer. ${FAILURE_NOTICE}`);
    if (choice?.finish_reason !== 'stop')
      return fallback(
        input,
        'incomplete',
        `OpenAI returned an incomplete answer. ${FAILURE_NOTICE}`,
      );
    json = JSON.parse(choice?.message?.content);
  } catch {
    return fallback(input, 'invalid_json', `OpenAI returned unusable output. ${FAILURE_NOTICE}`);
  }
  return fromModelReply(input, json, {
    mode: 'openai',
    name: 'OpenAI',
    failureNotice: FAILURE_NOTICE,
    notice: `OpenAI ${model} proposed these notes from fictional messages. Review each before it is used; OpenAI’s API terms apply.`,
  });
}
