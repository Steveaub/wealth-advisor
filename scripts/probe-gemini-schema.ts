/**
 * OPT-IN, approved bisection probe for the live 400 INVALID_ARGUMENT from gemini-3.5-flash-lite.
 * At most 3 fictional generation requests, stopping as soon as the cause is isolated, or at the
 * first quota, billing or credential error. It sends the app's own request (through
 * converseIntake) and changes only the response schema per step:
 *
 *   1. no response schema          fails -> not the schema; stop
 *   2. October-era properties      fails -> facts/goals size; stop
 *   3. October-era + requests      fails -> requests; passes -> intent/questionField/explanation
 *
 * Prints only the step, the HTTP status and Google's allowlisted status token. Never prints the
 * key, headers, prompts or provider bodies. The app is unchanged.
 */
import { emptyState } from '../src/lib/intake/contracts';
import {
  converseIntake,
  GEMINI_MODEL,
  GEMINI_RESPONSE_SCHEMA,
  providerErrorSummary,
} from '../src/lib/intake/gemini';

const MAX_CALLS = 3;
const PACE_MS = 10_000;
const OCTOBER = ['acknowledgement', 'question', 'facts', 'goals'];

type Schema = { properties: Record<string, unknown>; required?: string[] } & Record<
  string,
  unknown
>;
const only = (keep: string[]): Schema => {
  const s = GEMINI_RESPONSE_SCHEMA as Schema;
  return {
    ...s,
    properties: Object.fromEntries(Object.entries(s.properties).filter(([k]) => keep.includes(k))),
    required: (s.required ?? []).filter((k) => keep.includes(k)),
  };
};
const STEPS: { name: string; schema: Schema | null }[] = [
  { name: '1 no response schema', schema: null },
  { name: '2 October-era properties', schema: only(OCTOBER) },
  { name: '3 October-era + requests', schema: only([...OCTOBER, 'requests']) },
];

/**
 * --rename-type (approved follow-up, exactly 1 call): step 3's schema with the request item's
 * property "type" renamed "requestType", to tell a name clash from optional properties.
 */
const RENAME = process.argv.includes('--rename-type');
function renamedType(): Schema {
  const s = only([...OCTOBER, 'requests']);
  const requests = s.properties.requests as Record<string, unknown> & {
    items: Record<string, unknown> & { properties: Record<string, unknown>; required: string[] };
  };
  const { type, ...rest } = requests.items.properties;
  return {
    ...s,
    properties: {
      ...s.properties,
      requests: {
        ...requests,
        items: {
          ...requests.items,
          properties: { requestType: type, ...rest },
          required: requests.items.required.map((k) => (k === 'type' ? 'requestType' : k)),
        },
      },
    },
  };
}
/**
 * --type-only (approved follow-up, exactly 1 call): step 3's schema (maxItems 3 restored, as
 * step 3 sent it) with request items reduced to the required "type", so no item has optional
 * properties. Accepted means the optional item properties are the cause.
 */
const TYPE_ONLY = process.argv.includes('--type-only');
function typeOnly(): Schema {
  const s = only([...OCTOBER, 'requests']);
  const requests = s.properties.requests as Record<string, unknown> & {
    items: Record<string, unknown> & { properties: Record<string, unknown> };
  };
  return {
    ...s,
    properties: {
      ...s.properties,
      requests: {
        ...requests,
        maxItems: 3,
        items: {
          ...requests.items,
          properties: { type: requests.items.properties.type },
          required: ['type'],
        },
      },
    },
  };
}
const PLAN = RENAME
  ? [{ name: '4 requests with "type" renamed "requestType"', schema: renamedType() }]
  : TYPE_ONLY
    ? [{ name: '5 request items with only the required "type"', schema: typeOnly() }]
    : STEPS;

let variant: Schema | null = null;
let last = '';
const realFetch = globalThis.fetch;
globalThis.fetch = async (...args: Parameters<typeof fetch>) => {
  const [url, init] = args;
  if (!String(url).endsWith(':generateContent') || typeof init?.body !== 'string')
    return realFetch(...args);
  const body = JSON.parse(init.body);
  if (variant === null) delete body.generationConfig.responseJsonSchema;
  else body.generationConfig.responseJsonSchema = variant;
  const response = await realFetch(url, { ...init, body: JSON.stringify(body) });
  last = response.ok ? `http=${response.status}` : await providerErrorSummary(response.clone());
  return response;
};

if (
  !process.env.GEMINI_API_KEY ||
  process.env.GEMINI_INTAKE_ENABLED !== 'true' ||
  process.env.GEMINI_FREE_TIER_CONFIRMED !== 'true'
) {
  console.error('Not run: the key and both enablement settings are needed. Nothing was sent.');
  process.exitCode = 2;
} else {
  console.warn = () => {}; // the app's own fallback line repeats what is printed below
  console.log(`Probe of ${GEMINI_MODEL}: at most ${PLAN.length} fictional call(s).`);
  for (const [i, step] of PLAN.slice(0, MAX_CALLS).entries()) {
    if (i) await new Promise((r) => setTimeout(r, PACE_MS));
    variant = step.schema;
    last = '';
    await converseIntake({
      message:
        'In this fictional example I am married with 2 kids. I take home $8500 a month. I want to buy a home and retire.',
      turnId: `schema-probe-${i + 1}`,
      history: [],
      state: emptyState(),
      consent: true,
      providerConsent: true,
    });
    const ok = last.startsWith('http=200');
    console.log(`step ${step.name}: ${ok ? 'accepted' : 'rejected'} (${last || 'no response'})`);
    if (/http=(?:401|403|429)\b/.test(last) || !last) {
      console.log('Stopped: quota, billing, credential or network problem. Nothing more sent.');
      process.exitCode = 1;
      break;
    }
    const verdict = RENAME
      ? ok
        ? 'Cause is the request item property named "type".'
        : 'Not the name: the optional properties in requests are the next suspect.'
      : TYPE_ONLY
        ? ok
          ? 'Cause is the optional properties in the request items.'
          : 'Not the item properties: the optional requests field itself, or the array, remains.'
        : i === 0 && !ok
          ? 'Cause is outside the response schema (instruction, contents or settings).'
          : i === 1 && !ok
            ? 'Cause is in the October-era schema: the facts/goals arrays (fix B territory).'
            : i === 2
              ? ok
                ? 'Cause is intent, intentEvidence, explanation or questionField.'
                : 'Cause is the requests array.'
              : null;
    if (verdict) {
      console.log(`Result: ${verdict} Calls made: ${i + 1}.`);
      break;
    }
  }
}
