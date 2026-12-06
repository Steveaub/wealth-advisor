import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyState, type IntakeRequest } from '@/lib/intake/contracts';
import { fromModelReply } from '@/lib/intake/gemini';
import { containsSensitive, redactSensitive } from '@/lib/profile/facts';
import { appStateSchema, emptyAppState } from '@/lib/state/contracts';
import { LocalStateStore, STORAGE_KEY, parseStored } from '@/lib/state/persistence';
import { createAppReducer, type AppAction } from '@/lib/state/reducer';
import { handBuiltPlan, testDeps } from '@/lib/state/test-helpers';

// Built at run time so no key-shaped literal sits in the source.
const fakeKey = ['sk', 'proj', 'T3stOnly0000000000000000000000'].join('-');

class FakeStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
}
const run = (actions: AppAction[]) =>
  actions.reduce(createAppReducer(testDeps(handBuiltPlan)), {
    app: emptyAppState(),
    notices: [],
    hydrated: true,
  });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('P1: OpenAI consent in the saved session (Gemini retired)', () => {
  it('a session saved with the retired Gemini opt-in loads with OpenAI off', () => {
    const old = { ...emptyAppState(), consent: { fictionalOnly: true, provider: true } };
    const parsed = parseStored(JSON.stringify(old));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.state.consent.openai === true).toBe(false);
  });

  it('any consent change clears the retired Gemini flag and keeps the OpenAI choice', () => {
    const kept = run([
      { type: 'consent', fictionalOnly: true, openai: true },
      { type: 'consent', fictionalOnly: true },
    ]);
    expect(kept.app.consent).toMatchObject({ provider: false, openai: true });
  });

  it('withdrawing OpenAI, or the fictional-data agreement, turns OpenAI off', () => {
    const withdrawn = run([
      { type: 'consent', fictionalOnly: true, openai: true },
      { type: 'consent', fictionalOnly: true, openai: false },
    ]);
    expect(withdrawn.app.consent.openai).toBe(false);
    const unagreed = run([
      { type: 'consent', fictionalOnly: true, openai: true },
      { type: 'consent', fictionalOnly: false, openai: true },
    ]);
    expect(unagreed.app.consent).toMatchObject({ provider: false, openai: false });
  });

  it('the OpenAI opt-in survives save and reload', () => {
    const storage = new FakeStorage();
    const store = new LocalStateStore(storage);
    const s = run([{ type: 'consent', fictionalOnly: true, openai: true }]);
    store.save(s.app);
    expect(new LocalStateStore(storage).load()?.consent.openai).toBe(true);
  });
});

describe('Gemini retired: no route can send financial information to Google', () => {
  const body = (over: Partial<IntakeRequest> = {}): IntakeRequest => ({
    message: 'We take home $8,500 a month and have $12,000 in emergency cash.',
    turnId: 't1',
    history: [],
    state: emptyState(),
    consent: true,
    providerConsent: true,
    ...over,
  });
  const post = async (path: string, b: IntakeRequest) => {
    const mod =
      path === '/api/advisor'
        ? await import('@/app/api/advisor/route')
        : await import('@/app/api/intake/route');
    return mod.POST(
      new Request(`http://localhost:3000${path}`, {
        method: 'POST',
        headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
        body: JSON.stringify(b),
      }),
    );
  };
  const googleCalls = (fetch: ReturnType<typeof vi.fn>) =>
    fetch.mock.calls.filter(([url]) => String(url).includes('googleapis.com'));

  it.each(['/api/advisor', '/api/intake'])(
    '%s never calls Google, even with every old Gemini setting and opt-in',
    async (path) => {
      vi.stubEnv('GEMINI_INTAKE_ENABLED', 'true');
      vi.stubEnv('GEMINI_FREE_TIER_CONFIRMED', 'true');
      vi.stubEnv('GEMINI_API_KEY', 'test-only-gemini-key');
      vi.spyOn(console, 'info').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      for (const openai of ['false', 'true']) {
        vi.stubEnv('OPENAI_INTAKE_ENABLED', openai);
        vi.stubEnv('OPENAI_API_KEY', 'test-only-server-key');
        vi.resetModules();
        const fetch = vi.fn().mockRejectedValue(new TypeError('blocked in test'));
        vi.stubGlobal('fetch', fetch);
        for (const openaiConsent of [undefined, false, true]) {
          const r = await post(path, body({ openaiConsent }));
          expect(r.status).toBe(200);
          expect((await r.json()).mode).not.toBe('gemini');
        }
        expect(googleCalls(fetch)).toEqual([]);
        // Only the advisor chat, with OpenAI enabled and its own opt-in, may call OpenAI.
        const expected = path === '/api/advisor' && openai === 'true' ? 1 : 0;
        expect(fetch).toHaveBeenCalledTimes(expected);
      }
    },
  );

  it('no application module imports the Gemini transport', async () => {
    const { readdirSync, readFileSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(p);
      }
    };
    for (const dir of ['src/app', 'src/components', 'src/lib']) walk(dir);
    const importers = files.filter((f) => /\bconverseIntake\b/.test(readFileSync(f, 'utf8')));
    // Only its own definition remains, pending the cleanup PR.
    expect(importers.map((f) => f.split('\\').join('/'))).toEqual(['src/lib/intake/gemini.ts']);
  });
});

describe('P2: credentials never persist, never reach a provider, never block later turns', () => {
  it('detects and redacts OpenAI key shapes', () => {
    for (const k of [
      fakeKey,
      ['sk', 'T3stOnly0000000000000000000000'].join('-'),
      ['sk', 'svcacct', 'T3stOnly0000000000000000000000'].join('-'),
    ]) {
      expect(containsSensitive(`my key is ${k} ok`)).toBe(true);
      expect(redactSensitive(`my key is ${k} ok`)).toBe('my key is [redacted] ok');
    }
    expect(containsSensitive('ask-me later about the task-list')).toBe(false);
  });

  it('a pasted key is stored redacted, saved without it and reloads cleanly', () => {
    const s = run([
      { type: 'consent', fictionalOnly: true, openai: true },
      { type: 'addTurn', role: 'user', text: `Here is my key ${fakeKey} and we earn $8,500` },
    ]);
    expect(s.app.turns[0].text).not.toContain(fakeKey);
    expect(s.app.turns[0].text).toContain('[redacted]');
    const storage = new FakeStorage();
    const notices: string[] = [];
    new LocalStateStore(storage, (n) => notices.push(n)).save(s.app);
    expect(storage.data.get(STORAGE_KEY)).not.toContain(fakeKey);
    const reloaded = new LocalStateStore(storage, (n) => notices.push(n)).load();
    expect(notices).toEqual([]);
    expect(appStateSchema.safeParse(reloaded).success).toBe(true);
    expect(reloaded?.turns[0].text).toContain('$8,500');
  });

  it('after a redacted key, the next harmless message goes through and reaches OpenAI without it', async () => {
    vi.stubEnv('OPENAI_INTAKE_ENABLED', 'true');
    vi.stubEnv('OPENAI_API_KEY', 'test-only-server-key');
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.resetModules();
    const { POST } = await import('@/app/api/advisor/route');
    const fetch = vi.fn().mockResolvedValue(
      Response.json({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                intent: 'intake',
                intentEvidence: 'We earn',
                explanation: '',
                questionField: 'none',
                acknowledgement: 'Thanks.',
                question: '',
                facts: [],
                goals: [],
              }),
            },
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 10 },
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const body = (history: IntakeRequest['history']): IntakeRequest => ({
      message: 'We earn about $8,500 a month after tax.',
      turnId: 't2',
      history,
      state: emptyState(),
      consent: true,
      providerConsent: false,
      openaiConsent: true,
    });
    const post = (b: IntakeRequest) =>
      POST(
        new Request('http://localhost:3000/api/advisor', {
          method: 'POST',
          headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
          body: JSON.stringify(b),
        }),
      );
    // The raw key in history is still refused at the server (defence in depth)…
    expect((await post(body([{ role: 'user', text: `key ${fakeKey}` }]))).status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
    // …and the browser sends it redacted, so the next turn is not blocked.
    const ok = await post(body([{ role: 'user', text: redactSensitive(`key ${fakeKey}`) }]));
    expect(ok.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0][1].body)).not.toContain(fakeKey);
  });
});

describe('P2: model figures cannot be attributed to the wrong category (OpenAI private beta)', () => {
  const message = 'We have $12,000 in emergency cash and $80,000 invested.';
  const request: IntakeRequest = {
    message,
    turnId: 't1',
    history: [],
    state: emptyState(),
    consent: true,
    providerConsent: false,
    openaiConsent: true,
  };
  // The model quotes both facts correctly but swaps the categories in its own prose.
  const swapped = {
    intent: 'intake',
    intentEvidence: 'We have $12,000 in emergency cash',
    explanation:
      'Your $80,000 of emergency cash is a strong cushion. With $12,000 invested, you have room to grow. Building the cushion first is common.',
    questionField: null,
    acknowledgement: 'Thanks for sharing your emergency cash and investments.',
    question: '',
    facts: [
      {
        field: 'emergencySavingsCents',
        raw: '12000',
        evidence: '$12,000 in emergency cash',
        estimated: false,
      },
      {
        field: 'eligibleInvestmentsCents',
        raw: '80000',
        evidence: '$80,000 invested',
        estimated: false,
      },
    ],
    goals: [],
  };
  const reply = (figures: 'grounded' | 'none') =>
    fromModelReply(request, structuredClone(swapped), {
      mode: 'openai',
      name: 'OpenAI',
      failureNotice: 'x',
      notice: 'x',
      figures,
    });

  it('withholds every model sentence with a figure; the notes keep the right categories', () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = reply('none');
    expect(r.reply).not.toMatch(/\$80,000 of emergency|\$12,000 invested|\$\d/);
    // Prose without figures survives.
    expect(r.reply).toContain('Building the cushion first is common.');
    expect(r.facts.map((f) => [f.field, f.value])).toEqual([
      ['emergencySavingsCents', 1_200_000],
      ['eligibleInvestmentsCents', 8_000_000],
    ]);
  });

  it('the OpenAI transport always uses the figure-free rule', async () => {
    vi.stubEnv('OPENAI_INTAKE_ENABLED', 'true');
    vi.stubEnv('OPENAI_API_KEY', 'test-only-server-key');
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          choices: [
            {
              finish_reason: 'stop',
              message: { content: JSON.stringify({ ...swapped, questionField: 'none' }) },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 10 },
        }),
      ),
    );
    const { converseOpenAI } = await import('@/lib/intake/openai');
    const r = await converseOpenAI(request);
    expect(r.mode).toBe('openai');
    expect(r.reply).not.toMatch(/\$80,000 of emergency|\$12,000 invested/);
  });
});

describe('P2: spending and access controls', () => {
  it('the preflight estimate counts the structured-output schema as input', async () => {
    const { worstCaseUsd, costUsd, OPENAI_RESPONSE_SCHEMA, OPENAI_STYLE, MAX_OUTPUT_TOKENS } =
      await import('@/lib/intake/openai');
    const schemaChars = JSON.stringify(OPENAI_RESPONSE_SCHEMA).length;
    expect(schemaChars).toBeGreaterThan(1000);
    const withoutSchema = costUsd(
      'gpt-5.4-nano',
      Math.ceil((OPENAI_STYLE.length + 10) / 3),
      MAX_OUTPUT_TOKENS,
    );
    expect(worstCaseUsd('gpt-5.4-nano', 'x'.repeat(10))).toBeGreaterThan(
      withoutSchema + costUsd('gpt-5.4-nano', Math.floor(schemaChars / 3), 0) * 0.99,
    );
  });

  it('on a deployment OpenAI stays off until hosted access is confirmed', async () => {
    const { openaiEnabled } = await import('@/lib/intake/openai');
    vi.stubEnv('OPENAI_INTAKE_ENABLED', 'true');
    vi.stubEnv('OPENAI_API_KEY', 'test-only-server-key');
    expect(openaiEnabled()).toBe(true); // local development and tests
    vi.stubEnv('VERCEL', '1');
    expect(openaiEnabled()).toBe(false);
    vi.stubEnv('OPENAI_HOSTED_ACCESS_CONFIRMED', 'true');
    expect(openaiEnabled()).toBe(true);
    vi.stubEnv('VERCEL', '');
    vi.stubEnv('OPENAI_HOSTED_ACCESS_CONFIRMED', '');
    vi.stubEnv('NODE_ENV', 'production');
    expect(openaiEnabled()).toBe(false);
  });

  it('a deployment without the confirmation sends nothing to OpenAI', async () => {
    vi.stubEnv('OPENAI_INTAKE_ENABLED', 'true');
    vi.stubEnv('OPENAI_API_KEY', 'test-only-server-key');
    vi.stubEnv('VERCEL', '1');
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { converseOpenAI } = await import('@/lib/intake/openai');
    const r = await converseOpenAI({
      message: 'Hello',
      turnId: 't',
      history: [],
      state: emptyState(),
      consent: true,
      providerConsent: false,
      openaiConsent: true,
    });
    expect(r.mode).toBe('local');
    expect(fetch).not.toHaveBeenCalled();
  });
});
