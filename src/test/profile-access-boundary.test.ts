import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * T-A9 (S3.2b spec §3.4 requirement 3): the profile database is reached only through
 * profile-rpc.server.ts, with exactly the three RPCs, one request per call and no
 * application-managed transaction. A static scan of every application source file.
 */
const ROOT = join(process.cwd(), 'src');
const CLIENT = 'lib/supabase/profile-rpc.server.ts';

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}
const files = sources(ROOT).map((path) => ({
  path: relative(ROOT, path).split(sep).join('/'),
  text: readFileSync(path, 'utf8'),
}));

describe('profile access boundary (T-A9)', () => {
  it('only the profile client and the config module mention the secret key', () => {
    const users = files
      .filter((f) => /SUPABASE_SECRET_KEY|secretKey/.test(f.text))
      .map((f) => f.path);
    expect(users.sort()).toEqual(['lib/supabase/config.ts', CLIENT].sort());
    // The route only passes the config through; it never reads the key itself.
    const route = files.find((f) => f.path === 'app/api/profile/route.ts')!;
    expect(route.text).not.toMatch(/SUPABASE_SECRET_KEY|secretKey/);
  });

  it('no table access, database driver or transaction statement anywhere in the app', () => {
    for (const f of files) {
      expect(f.text, f.path).not.toMatch(/\.from\(\s*['"`]financial_profiles/);
      expect(f.text, f.path).not.toMatch(/from ['"](pg|postgres|@neondatabase\/serverless)['"]/);
      expect(f.text, f.path).not.toMatch(/\b(BEGIN|COMMIT|ROLLBACK)\s*;/i);
    }
  });

  it('only the profile client calls the Data API or an RPC, and only the three RPCs', () => {
    for (const f of files.filter((f) => f.path !== CLIENT)) {
      expect(f.text, f.path).not.toMatch(/\/rest\/v1|\.rpc\(/);
    }
    const client = files.find((f) => f.path === CLIENT)!.text;
    const names = [...client.matchAll(/'(\w+_financial_profile)'/g)].map((m) => m[1]);
    expect([...new Set(names)].sort()).toEqual([
      'get_financial_profile',
      'reset_financial_profile',
      'save_financial_profile',
    ]);
    // One request per call, never retried.
    expect(client.match(/globalThis\.fetch\(/g)).toHaveLength(1);
  });

  it('the profile client is never imported by a client component', () => {
    for (const f of files.filter((f) => /['"]use client['"]/.test(f.text)))
      expect(f.text, f.path).not.toMatch(/profile-rpc\.server|SUPABASE_SECRET_KEY/);
  });
});
