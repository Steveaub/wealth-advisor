import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appStateSchema, emptyAppState } from './contracts';
import { parseStored } from './persistence';

/**
 * The database creates and resets profiles to a fixed empty document
 * (financial_profiles_empty_state in supabase/migrations). It must be exactly the app's own
 * empty state, or a new or reset profile would fail to load.
 */
const MIGRATIONS = join(process.cwd(), 'supabase', 'migrations');

function databaseEmptyState(): unknown {
  // The latest migration that defines it wins, as it would in the database.
  const defining = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => readFileSync(join(MIGRATIONS, f), 'utf8'))
    .filter((sql) => sql.includes('EMPTY_APP_STATE_BEGIN'));
  const sql = defining.at(-1);
  if (!sql) throw new Error('No migration defines financial_profiles_empty_state');
  const block = sql.slice(sql.indexOf('EMPTY_APP_STATE_BEGIN'), sql.indexOf('EMPTY_APP_STATE_END'));
  const literal = block.match(/select '(\{.*\})'::jsonb/s)?.[1];
  if (!literal) throw new Error('The empty-state literal was not found between the markers');
  return JSON.parse(literal);
}

describe('the database empty profile document', () => {
  it('equals emptyAppState()', () => {
    expect(databaseEmptyState()).toEqual(emptyAppState());
  });

  it('is a valid AppState that the app loads without a notice', () => {
    const state = databaseEmptyState();
    expect(appStateSchema.safeParse(state).success).toBe(true);
    expect(parseStored(JSON.stringify(state))).toEqual({ ok: true, state: emptyAppState() });
  });
});
