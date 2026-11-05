import { describe, it, expect } from 'vitest';
import config from '../../next.config';
describe('security response defaults', () => {
  it('disallows framing and MIME sniffing', async () => {
    const rules = await config.headers!();
    expect(rules[0].headers).toEqual(
      expect.arrayContaining([
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
      ]),
    );
  });
});
