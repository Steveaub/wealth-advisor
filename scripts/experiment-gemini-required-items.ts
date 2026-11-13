/**
 * ONE approved live experiment (Codex's design) for the gemini-3.5-flash-lite 400.
 *
 * The app builds its own failing request (same model, endpoint, fictional message, system
 * instruction, full response schema and generation settings). Exactly one JSON path is then
 * changed: generationConfig.responseJsonSchema.properties.requests.items.required becomes all
 * five request properties. The outer "requests" field stays optional and requests.maxItems is
 * not reintroduced. Before anything is sent, the two bodies are compared and the run stops
 * unless they differ at exactly that path.
 *
 * Network: one model metadata GET (credential, project and model check; no generation), then
 * exactly one generation POST. No retries, fallback models or other probes. The reply is checked
 * with the app's own contract (converseIntake's schema validation). Records only fingerprints,
 * HTTP status, allowlisted error tokens and Google's redacted message; never the key, headers,
 * prompts or reply text. The app is unchanged.
 *
 *   npx tsx scripts/experiment-gemini-required-items.ts --offline   (fake network, nothing sent)
 */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { emptyState } from '../src/lib/intake/contracts';
import {
  converseIntake,
  GEMINI_ENDPOINT,
  GEMINI_MODEL,
  providerErrorSummary,
} from '../src/lib/intake/gemini';
import { jsonDiffPaths, redactProviderMessage } from '../src/lib/intake/provider-diagnostics';

const PATH = 'generationConfig.responseJsonSchema.properties.requests.items.required';
const ALL_REQUIRED = ['type', 'view', 'optionId', 'stepId', 'evidence'];
const OFFLINE = process.argv.includes('--offline');
const OUT = process.argv.find((a) => a.startsWith('--out='))?.slice('--out='.length);
const MESSAGE =
  'In this fictional example I am married with 2 kids. I take home $8500 a month. I want to buy a home and retire.';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const record: Record<string, unknown> = {
  experiment: 'requests.items.required = all five properties',
  at: new Date().toISOString(),
  model: GEMINI_MODEL,
  endpoint: new URL(GEMINI_ENDPOINT).pathname,
  offline: OFFLINE,
  posts: 0,
};
const finish = (verdict: string, exitCode: number) => {
  record.verdict = verdict;
  console.log(JSON.stringify(record, null, 2));
  if (OUT) writeFileSync(OUT, `${JSON.stringify(record, null, 2)}\n`);
  process.exitCode = exitCode;
};

/** The real network, or, with --offline, a fake that answers 200 with a valid reply. */
const network: typeof fetch = OFFLINE
  ? async (input) =>
      String(input).endsWith(':generateContent')
        ? new Response(
            JSON.stringify({
              candidates: [
                {
                  finishReason: 'STOP',
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          intent: 'intake',
                          intentEvidence: 'I take home $8500 a month',
                          explanation: '',
                          questionField: null,
                          acknowledgement: 'Thanks.',
                          question: 'What are your essentials each month?',
                          facts: [],
                          goals: [],
                        }),
                      },
                    ],
                  },
                },
              ],
            }),
          )
        : Response.json({
            name: `models/${GEMINI_MODEL}`,
            supportedGenerationMethods: ['generateContent'],
          })
  : globalThis.fetch.bind(globalThis);

async function main() {
  if (OFFLINE) {
    process.env.GEMINI_API_KEY = 'offline-not-a-key';
    process.env.GEMINI_INTAKE_ENABLED = 'true';
    process.env.GEMINI_FREE_TIER_CONFIRMED = 'true';
  }
  const key = process.env.GEMINI_API_KEY;
  if (
    !key ||
    process.env.GEMINI_INTAKE_ENABLED !== 'true' ||
    process.env.GEMINI_FREE_TIER_CONFIRMED !== 'true'
  )
    return finish('not run: key and both enablement settings are needed; nothing sent', 2);

  // 1. Credential, project and model: one metadata GET, no generation.
  try {
    const meta = await network(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}`,
      {
        headers: { 'x-goog-api-key': key },
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      },
    );
    record.metadata = meta.ok ? `http=${meta.status}` : await providerErrorSummary(meta);
    const data = meta.ok ? await meta.json() : null;
    if (
      !meta.ok ||
      data?.name !== `models/${GEMINI_MODEL}` ||
      !data?.supportedGenerationMethods?.includes('generateContent')
    )
      return finish('inconclusive: credential, project or model check failed; no POST sent', 1);
  } catch {
    record.metadata = 'network error';
    return finish('inconclusive: metadata check could not reach Google; no POST sent', 1);
  }

  // 2. The app's own request, changed at exactly one path, sent at most once.
  let stopReason: string | null = null;
  let status: number | null = null;
  globalThis.fetch = async (input, init) => {
    if (record.posts !== 0) throw new Error('second POST refused');
    if (!String(input).endsWith(':generateContent') || typeof init?.body !== 'string') {
      stopReason = 'unexpected request';
      throw new Error(stopReason);
    }
    const original = JSON.parse(init.body);
    const experiment = JSON.parse(init.body);
    const requests = experiment.generationConfig?.responseJsonSchema?.properties?.requests;
    record.originalRequired = requests?.items?.required ?? null;
    record.requestsOuterRequired =
      experiment.generationConfig?.responseJsonSchema?.required?.includes('requests') ?? null;
    record.requestsMaxItems = requests?.maxItems ?? null;
    if (requests?.items) requests.items.required = ALL_REQUIRED;
    const body = JSON.stringify(experiment);
    const diff = jsonDiffPaths(original, experiment);
    record.diffPaths = diff;
    record.originalFingerprint = { sha256: sha256(init.body), bytes: init.body.length };
    record.experimentFingerprint = { sha256: sha256(body), bytes: body.length };
    if (diff.length !== 1 || diff[0] !== PATH || record.requestsOuterRequired !== false) {
      stopReason = 'request bodies do not differ at exactly the one path';
      throw new Error(stopReason);
    }
    record.posts = 1;
    const response = await network(input, { ...init, body });
    status = response.status;
    if (!response.ok) {
      record.error = await providerErrorSummary(response.clone());
      try {
        record.errorMessage = redactProviderMessage((await response.json())?.error?.message, key);
      } catch {
        record.errorMessage = null;
      }
    }
    return response;
  };
  console.warn = () => {}; // the app's fallback line repeats what is recorded

  const result = await converseIntake({
    message: MESSAGE,
    turnId: 'experiment-required-items',
    history: [],
    state: emptyState(),
    consent: true,
    providerConsent: true,
  });
  record.http = status;
  record.mode = result.mode;
  record.fallbackReason = result.fallbackReason ?? null;
  if (stopReason) return finish(`not sent: ${stopReason}`, 1);
  if (status === 200 && result.mode === 'gemini') {
    // Additional, informational checks from the connectivity contract.
    record.contract = {
      validApplicationOutput: true,
      income850000: result.facts.some(
        (f) => f.field === 'monthlyIncomeCents' && f.value === 850_000,
      ),
      homeGoal: result.goals.some((g) => g.kind === 'home'),
      retirementGoal: result.goals.some((g) => g.kind === 'retirement'),
    };
    return finish('HTTP 200 + valid application output: supports the proposed fix', 0);
  }
  if (status === 200)
    return finish(
      'HTTP 200 + invalid application output: provider accepted the schema; integration still needs work',
      1,
    );
  if (status === 400) return finish('HTTP 400: this change is insufficient', 1);
  return finish('inconclusive: authentication, quota or network failure', 1);
}

void main();
