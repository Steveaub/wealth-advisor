import { expect, test } from '@playwright/test';
import { readProfile, resetProfile, saveProfile } from '../src/lib/supabase/profile-rpc.server';
import { redirectRig } from './fixtures/redirecting-server';

/**
 * PR #88 review: the profile RPC client never follows a redirect. This runs the real Node fetch
 * against two fictional local servers (the unit suite has no network): the first answers every
 * request with a redirect to the second. Nothing here touches Supabase.
 */
const GEN = '0b6c6f7e-3f4a-4d55-9c1e-2a7b8c9d0e1f';
const who = { userId: '11111111-1111-4111-8111-111111111111', sessionId: GEN };

for (const status of [301, 302, 303, 307, 308]) {
  test(`real fetch, ${status}: one request per operation, none followed, key never forwarded`, async () => {
    const rig = await redirectRig();
    try {
      rig.setStatus(status);
      const config = {
        url: rig.originUrl,
        secretKey: 'sb_secret_fictional_redirect_check',
        rollbackEvidence: true,
      };
      const sent: string[] = [];
      expect(
        await saveProfile(config, who, { generation: GEN, revision: 3 }, {}, () =>
          sent.push('save'),
        ),
      ).toEqual({ outcome: 'unknown' });
      expect(await resetProfile(config, who, GEN, () => sent.push('reset'))).toEqual({
        outcome: 'unknown',
      });
      expect(await readProfile(config, who)).toEqual({ kind: 'unavailable' });
      expect(sent).toEqual(['save', 'reset']);
      expect(rig.origin.map((r) => r.path)).toEqual([
        '/rest/v1/rpc/save_financial_profile',
        '/rest/v1/rpc/reset_financial_profile',
        '/rest/v1/rpc/get_financial_profile',
      ]);
      expect(rig.target).toHaveLength(0);
    } finally {
      await rig.close();
    }
  });
}

test('control: with redirects followed, the key would reach the destination', async () => {
  // Shows the rig detects a follow, so the zero above is meaningful.
  const rig = await redirectRig();
  try {
    await fetch(`${rig.originUrl}/rest/v1/rpc/get_financial_profile`, {
      method: 'POST',
      headers: { apikey: 'sb_secret_fictional_redirect_check' },
      body: '{}',
    });
    expect(rig.target).toHaveLength(1);
    expect(rig.target[0].headers.apikey).toBe('sb_secret_fictional_redirect_check');
  } finally {
    await rig.close();
  }
});
