import { describe, expect, it } from 'vitest';
import { jsonDiffPaths, redactProviderMessage } from './provider-diagnostics';

describe('jsonDiffPaths', () => {
  const base = {
    generationConfig: {
      maxOutputTokens: 2048,
      responseJsonSchema: {
        required: ['facts'],
        properties: { requests: { type: 'array', items: { required: ['type'] } } },
      },
    },
    contents: [{ role: 'user', parts: [{ text: 'fictional' }] }],
  };
  const clone = () => JSON.parse(JSON.stringify(base));

  it('finds nothing for equal values', () => {
    expect(jsonDiffPaths(base, clone())).toEqual([]);
  });

  it('reports a changed array at its own path, once', () => {
    const b = clone();
    b.generationConfig.responseJsonSchema.properties.requests.items.required = [
      'type',
      'view',
      'optionId',
      'stepId',
      'evidence',
    ];
    expect(jsonDiffPaths(base, b)).toEqual([
      'generationConfig.responseJsonSchema.properties.requests.items.required',
    ]);
  });

  it('reports added, removed and nested changes separately', () => {
    const b = clone();
    b.generationConfig.responseJsonSchema.properties.requests.maxItems = 3;
    delete b.generationConfig.maxOutputTokens;
    b.contents[0].parts[0].text = 'other';
    expect(jsonDiffPaths(base, b).sort()).toEqual(
      [
        'contents',
        'generationConfig.maxOutputTokens',
        'generationConfig.responseJsonSchema.properties.requests.maxItems',
      ].sort(),
    );
  });
});

describe('redactProviderMessage (connectivity check only)', () => {
  const key = 'test-only-configured-key-123';

  it('keeps a schema error readable', () => {
    expect(
      redactProviderMessage(
        'Invalid JSON payload received. Unknown name "foo" at \'generation_config.response_json_schema\'.',
        key,
      ),
    ).toBe(
      'Invalid JSON payload received. Unknown name "foo" at \'generation_config.response_json_schema\'.',
    );
  });

  it('removes the configured key and anything shaped like a Google API key', () => {
    const out = redactProviderMessage(
      `bad key ${key} and AIzaSyA1234567890abcdefghijk in text`,
      key,
    )!;
    expect(out).not.toContain(key);
    expect(out).not.toMatch(/AIza/);
    expect(out).toBe('bad key [redacted] and [redacted] in text');
  });

  it('drops control characters and cuts long messages to 500 characters', () => {
    expect(redactProviderMessage('a\nb\u0007c', key)).toBe('a b c');
    const long = redactProviderMessage('x'.repeat(2000), key)!;
    expect(long).toHaveLength(501);
    expect(long.endsWith('…')).toBe(true);
  });

  it('returns null for anything that is not a message', () => {
    for (const v of [undefined, null, 42, '', '   ', { message: 'x' }])
      expect(redactProviderMessage(v, key)).toBeNull();
  });
});
