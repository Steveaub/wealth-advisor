import { describe, expect, it } from 'vitest';
import { redactProviderMessage } from './provider-diagnostics';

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
