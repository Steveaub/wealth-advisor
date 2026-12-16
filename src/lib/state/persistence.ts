import { containsSensitive, redactSensitive } from '@/lib/profile/facts';
import { MAX_STORED_TURNS, appStateSchema, type AppState, type StateStore } from './contracts';

/**
 * Browser persistence for the single AppState document (spec §4.7). Every load is validated;
 * anything corrupt, from another schema version, or holding an identifier-shaped string is
 * discarded with a notice rather than partly used. Nothing is ever sent to a server.
 */
export const STORAGE_KEY = 'wealth-advisor:state';

export const NOTICES = {
  corrupt: 'Saved session could not be read, so it was discarded and a fresh session started.',
  schema:
    'Saved session was from an older version, so it was discarded and a fresh session started.',
  sensitive:
    'Saved session contained something that looked like an account number or credential, so it was discarded and a fresh session started.',
  memoryOnly:
    'Browser storage is unavailable, so this session is kept in memory only and will be lost on reload.',
  notSaved: 'This change could not be saved in your browser; it stays on this page until reload.',
  // S2 interim containment: plans are not yet saved to the account (S3).
  legacyKept:
    'Notes saved in this browser before accounts existed were not added to your account. They are kept on this device until you can choose what to do with them in a later update.',
} as const;

type Notify = (notice: string) => void;

/** Every string anywhere in the value, so numbers (cents) are never mistaken for identifiers. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => strings(v, out));
  return out;
}

export function holdsSensitive(value: unknown): boolean {
  return strings(value).some(containsSensitive);
}

/** Last 12 turns only, each redacted; applied before every save. */
export function minimizeTurns(turns: AppState['turns']): AppState['turns'] {
  return turns
    .slice(-MAX_STORED_TURNS)
    .map((t) => ({ ...t, text: redactSensitive(t.text).slice(0, 1800) }));
}

/** Parses a stored document; returns the state or the reason it was discarded. */
export function parseStored(
  raw: string,
): { ok: true; state: AppState } | { ok: false; notice: string } {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, notice: NOTICES.corrupt };
  }
  if (!json || typeof json !== 'object') return { ok: false, notice: NOTICES.corrupt };
  if ((json as { schemaVersion?: unknown }).schemaVersion !== 1)
    return { ok: false, notice: NOTICES.schema };
  if (holdsSensitive(json)) return { ok: false, notice: NOTICES.sensitive };
  const parsed = appStateSchema.safeParse(json);
  if (!parsed.success) return { ok: false, notice: NOTICES.corrupt };
  // Nothing in the demo can produce verified progress; a document claiming it is not ours.
  if (parsed.data.progress.some((p) => p.provenance === 'provider_verified'))
    return { ok: false, notice: NOTICES.corrupt };
  return { ok: true, state: parsed.data };
}

export class MemoryStateStore implements StateStore {
  private state: AppState | null = null;
  load() {
    return this.state;
  }
  save(s: AppState) {
    this.state = appStateSchema.parse({ ...s, turns: minimizeTurns(s.turns) });
  }
  clear() {
    this.state = null;
  }
}

export class LocalStateStore implements StateStore {
  constructor(
    private readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
    private readonly notify: Notify = () => {},
    private readonly key: string = STORAGE_KEY,
  ) {}

  load(): AppState | null {
    let raw: string | null;
    try {
      raw = this.storage.getItem(this.key);
    } catch {
      this.notify(NOTICES.memoryOnly);
      return null;
    }
    if (raw === null) return null;
    const result = parseStored(raw);
    if (result.ok) return result.state;
    this.notify(result.notice);
    this.clear();
    return null;
  }

  save(s: AppState): void {
    const parsed = appStateSchema.safeParse({ ...s, turns: minimizeTurns(s.turns) });
    if (!parsed.success || holdsSensitive(parsed.data)) {
      this.notify(NOTICES.notSaved);
      return;
    }
    try {
      this.storage.setItem(this.key, JSON.stringify(parsed.data));
    } catch {
      this.notify(NOTICES.notSaved);
    }
  }

  clear(): void {
    try {
      this.storage.removeItem(this.key);
    } catch {
      // Storage is already unreachable; nothing remains to clear.
    }
  }
}

/** Uses the given browser storage when it works, otherwise an in-memory store with a notice. */
export function createStateStore(
  storage: (() => Storage | undefined) | undefined,
  notify: Notify,
  key: string = STORAGE_KEY,
): StateStore {
  try {
    const s = storage?.();
    if (s) {
      const probe = `${STORAGE_KEY}:probe`;
      s.setItem(probe, '1');
      s.removeItem(probe);
      return new LocalStateStore(s, notify, key);
    }
  } catch {
    // Fall through to memory.
  }
  notify(NOTICES.memoryOnly);
  return new MemoryStateStore();
}
