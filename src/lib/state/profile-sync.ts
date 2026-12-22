import { z } from 'zod';
import { appStateSchema, emptyAppState, type AppState } from './contracts';
import { minimizeTurns } from './persistence';
import { sameDocument } from './profile-document';

/**
 * S3.3 client persistence: keeps the signed-in person's plan in step with GET/PUT/DELETE
 * /api/profile (S3.2b spec §2 and §5). Pure logic with injected fetch and timers; the React hook
 * (use-app-store.ts) only forwards edits and renders the view.
 *
 * Rules this class enforces:
 * - Every save names the generation and revision it was based on (compare-and-set), so a save can
 *   never overwrite newer data or restore a reset profile.
 * - One request at a time. Edits made while a save is in flight are sent afterwards, as a new save
 *   based on the revision that save committed.
 * - No write is ever retried automatically. After any write that did not commit (or whose outcome
 *   is unknown) autosave pauses until the person chooses what to do.
 * - An unknown outcome stays unknown: a later read can only establish the saved state (§5), never
 *   that this request committed. Reads may repeat; writes never do.
 * - Unsaved changes stay in page memory, never in browser storage.
 */

export const SAVE_DEBOUNCE_MS = 800;
/** Used when an unknown outcome arrives without the server's own value (e.g. a lost response). */
export const DEFAULT_RECHECK_MS = 15_000;
/** Longer than the route's 30 s limit: a missing answer after this is a lost response. */
export const REQUEST_TIMEOUT_MS = 35_000;

export interface Base {
  generation: string;
  revision: number;
}
export interface Remote extends Base {
  state: AppState;
}

/** Fixed, app-authored texts. Nothing the server or the person sent is shown. */
export const SYNC_TEXT = {
  loading: 'Loading your saved plan…',
  loadUnavailable:
    'Your saved plan can’t be loaded right now. Nothing was changed. Try again in a moment.',
  loadUnreadable:
    'Your saved plan can’t be opened by this version of the app. It was not changed or deleted.',
  authUnavailable:
    'We couldn’t check your sign-in just now. Nothing was changed. Try again in a moment.',
  localOnly:
    'Saving to your account isn’t available on this server, so this plan is kept on this page only and will be lost when you leave.',
  saved: 'All changes saved',
  unsaved: 'Unsaved changes',
  saving: 'Saving…',
  updatedElsewhere: 'Updated with changes saved on another tab or device.',
  inSavedProfile: 'Your changes are in your saved profile.',
  signedOut:
    'Your session has ended, so nothing more can be saved. Your unsaved changes are still on this page, but signing in again will discard them.',
  unknown: 'We can’t tell whether your last change was saved. Your changes are still on this page.',
  checking: 'Checking your saved plan…',
  undetermined:
    'We can’t tell yet whether your last change was saved. Your changes are still on this page.',
  checkFailed:
    'We can’t check your saved plan right now. Your changes are still on this page; nothing was sent again.',
  changedElsewhere:
    'Your plan was changed on another tab or device. Choose which version to keep; nothing is overwritten until you do.',
  resetElsewhere:
    'Your plan was reset on another tab or device. Your changes are still on this page; they are saved again only if you choose to.',
  reviewingChanged:
    'You’re viewing the version saved on another tab or device. Your own changes are kept separately until you choose.',
  reviewingReset:
    'You’re viewing the reset plan. Your own changes are kept separately until you choose.',
  conflictUnloaded:
    'Your plan was changed elsewhere, and the latest version can’t be loaded right now. Your changes are still on this page.',
  resetDone: 'Your plan was cleared and your saved profile started fresh.',
  resetNotDone:
    'Nothing was reset because your plan changed on another tab or device. Review it, then start fresh again if you still want to.',
  resetUnknown: 'We can’t tell whether your plan was reset.',
  resetHappened: 'Your saved profile was reset.',
  resetUndetermined:
    'We can’t tell whether your plan was reset. Your saved plan is shown below; start fresh again if you still want to.',
  reauthenticate: 'For your security, sign in again to start fresh. Nothing was changed.',
  failedGeneric: 'The save didn’t go through, and nothing was changed.',
} as const;

/** Server texts for confirmed refusals (fixed §2.6 texts), shown as they are; others map here. */
const KNOWN_REFUSALS = new Set([
  'invalid_request',
  'too_large',
  'json_required',
  'unsupported_schema',
  'invalid_document',
  'provider_facts',
  'sensitive_content',
  'engine_rejected',
  'write_rolled_back',
  'request_failed',
  'auth_unavailable',
  'origin_refused',
]);

export type CheckState = 'waiting' | 'checking' | 'undetermined' | 'failed';

export type SaveStatus =
  | { kind: 'saved'; note?: string }
  | { kind: 'unsaved' }
  | { kind: 'saving' }
  /** A confirmed refusal or rollback: nothing was saved. Autosave pauses until "Try again". */
  | { kind: 'failed'; message: string }
  /** A save whose outcome is unknown (§5). */
  | { kind: 'unknown'; basedOn: Base; intended: AppState; check: CheckState }
  /** A reset whose outcome is unknown. `remote` is the saved plan once a re-read has loaded it. */
  | { kind: 'reset_unknown'; generation: string; check: CheckState; remote: Remote | null }
  /**
   * Another version was saved. `mine` is set once the person has chosen to review it: the page
   * then shows the saved version, and their own plan is held here, separately, until they choose.
   */
  | {
      kind: 'conflict';
      cause: 'changed' | 'reset';
      remote: Remote | null;
      message?: string;
      mine?: AppState;
    }
  | { kind: 'resetting' }
  | { kind: 'reauthenticate' }
  | { kind: 'signed_out' };

export type SyncView =
  | { phase: 'loading' }
  | { phase: 'load_failed'; message: string; retryable: boolean }
  | { phase: 'signed_out' }
  /** The server has no profile storage: the plan stays in page memory (signed-out behavior). */
  | { phase: 'local_only' }
  | { phase: 'ready'; status: SaveStatus };

export interface SyncDeps {
  fetch: typeof fetch;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  debounceMs?: number;
}

export interface SyncCallbacks {
  /** Replace the page's plan with a saved one (load, adopting another device's save, reset). */
  adopt(state: AppState, notice?: string): void;
  /** Show a one-off notice. */
  notice(text: string): void;
  /** The view changed. */
  changed(view: SyncView): void;
}

const uuid = z.uuid();
const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const readBody = z.object({ generation: uuid, revision, state: z.unknown() });
const committedBody = z.object({ outcome: z.literal('committed'), generation: uuid, revision });
const errorBody = z.object({
  code: z.string(),
  error: z.string().optional(),
  outcome: z.enum(['committed', 'not_committed', 'unknown']).optional(),
  recheckAfterMs: z.number().int().min(0).max(600_000).optional(),
});

type ReadResult =
  | { kind: 'ok'; remote: Remote }
  | { kind: 'signed_out' }
  | { kind: 'unconfigured' }
  | { kind: 'unreadable' }
  | { kind: 'auth_unavailable' }
  | { kind: 'unavailable' };

type WriteResult =
  | { kind: 'committed'; base: Base }
  | { kind: 'conflict' }
  | { kind: 'signed_out' }
  | { kind: 'reauthenticate' }
  | { kind: 'refused'; message: string }
  | { kind: 'unknown'; recheckAfterMs: number };

/** The document exactly as it is sent and stored: last 12 turns, redacted (as the server keeps it). */
export function storedForm(app: AppState): AppState {
  const parsed = appStateSchema.safeParse({ ...app, turns: minimizeTurns(app.turns) });
  return parsed.success ? parsed.data : app;
}

async function json(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return undefined;
  }
}

export class ProfileSync {
  private view: SyncView = { phase: 'loading' };
  private base: Base | null = null;
  /** The stored form of the plan at `base`. */
  private saved: AppState | null = null;
  /** The page's current plan. */
  private current: AppState | null = null;
  private busy = false;
  private debounce: unknown = null;
  private recheck: unknown = null;
  private disposed = false;

  constructor(
    private readonly deps: SyncDeps,
    private readonly cb: SyncCallbacks,
  ) {}

  getView(): SyncView {
    return this.view;
  }

  /** True when leaving the page could lose changes or interrupt a request. */
  hasUnsavedWork(): boolean {
    if (this.view.phase !== 'ready') return false;
    const k = this.view.status.kind;
    return (
      this.busy || this.differs() || k === 'unknown' || k === 'reset_unknown' || k === 'conflict'
    );
  }

  dispose() {
    this.disposed = true;
    this.cancelTimers();
  }

  /** Loads the saved plan. Also the "Try again" of a failed load. */
  async load(): Promise<void> {
    if (this.busy) return;
    this.setView({ phase: 'loading' });
    this.busy = true;
    const read = await this.read();
    this.busy = false;
    if (this.disposed) return;
    switch (read.kind) {
      case 'ok':
        this.base = { generation: read.remote.generation, revision: read.remote.revision };
        this.saved = storedForm(read.remote.state);
        this.current = read.remote.state;
        this.setStatus({ kind: 'saved' });
        this.cb.adopt(read.remote.state);
        return;
      case 'signed_out':
        return this.setView({ phase: 'signed_out' });
      case 'unconfigured':
        return this.setView({ phase: 'local_only' });
      case 'unreadable':
        return this.setView({
          phase: 'load_failed',
          message: SYNC_TEXT.loadUnreadable,
          retryable: false,
        });
      case 'auth_unavailable':
        return this.setView({
          phase: 'load_failed',
          message: SYNC_TEXT.authUnavailable,
          retryable: true,
        });
      case 'unavailable':
        return this.setView({
          phase: 'load_failed',
          message: SYNC_TEXT.loadUnavailable,
          retryable: true,
        });
    }
  }

  /** Called with the page's plan after every change. Schedules a save when autosave is on. */
  edited(app: AppState) {
    this.current = app;
    if (this.view.phase !== 'ready') return;
    const kind = this.view.status.kind;
    if (kind !== 'saved' && kind !== 'unsaved') return;
    if (!this.differs()) {
      this.clearDebounce();
      if (kind === 'unsaved') this.setStatus({ kind: 'saved' });
      return;
    }
    // Shown at once, even while a focus re-read is in flight; the save itself is scheduled when
    // that read answers, against the base the page still holds (refresh()).
    this.setStatus({ kind: 'unsaved' });
    this.clearDebounce();
    if (this.busy) return;
    this.debounce = this.deps.setTimeout(() => {
      this.debounce = null;
      void this.autosave();
    }, this.deps.debounceMs ?? SAVE_DEBOUNCE_MS);
  }

  /** Sends pending changes now (e.g. before leaving), only if autosave would. */
  async flush(): Promise<void> {
    this.clearDebounce();
    await this.autosave();
  }

  /**
   * The person's explicit choice to send their current plan again: after a confirmed failure, an
   * undetermined unknown outcome ("Save again", same base, so at most one of the two commits), or
   * a conflict ("Keep my version", based on the saved version they were shown).
   */
  async saveAgain(): Promise<void> {
    if (this.view.phase !== 'ready' || this.busy) return;
    const s = this.view.status;
    let base: Base | null = null;
    if (s.kind === 'failed') base = this.base;
    else if (s.kind === 'unknown' && s.check === 'undetermined') base = s.basedOn;
    else if (s.kind === 'conflict' && s.remote && s.mine) {
      // Only after the person has seen the saved version they are replacing (PR #89 review).
      base = { generation: s.remote.generation, revision: s.remote.revision };
      this.current = s.mine;
      this.cb.adopt(s.mine);
    }
    if (!base || !this.current) return;
    await this.put(base);
  }

  /**
   * Conflict: shows the saved version on the page so the person can see what "Use my version"
   * would replace. Their own plan is held separately, unchanged, until they choose.
   */
  review() {
    if (this.view.phase !== 'ready') return;
    const s = this.view.status;
    if (s.kind !== 'conflict' || !s.remote || s.mine || s.message || !this.current) return;
    const mine = this.current;
    this.base = { generation: s.remote.generation, revision: s.remote.revision };
    this.saved = storedForm(s.remote.state);
    this.current = s.remote.state;
    this.cb.adopt(s.remote.state);
    this.setStatus({ ...s, mine });
  }

  /** Conflict or undetermined reset: keep the saved version and drop the page's changes. */
  keepSaved() {
    if (this.view.phase !== 'ready') return;
    const s = this.view.status;
    // Under review the saved version is already on the page: keep it, and save any edits the
    // person made to it while reviewing, as usual.
    if (s.kind === 'conflict' && s.mine) {
      this.setStatus({ kind: 'saved' });
      return this.edited(this.current ?? s.remote?.state ?? emptyAppState());
    }
    const remote = s.kind === 'conflict' || s.kind === 'reset_unknown' ? s.remote : null;
    if (!remote) return;
    this.adoptRemote(remote);
  }

  /** Re-reads after an unknown outcome or an unloaded conflict. Never sends a write. */
  async check(): Promise<void> {
    if (this.view.phase !== 'ready' || this.busy) return;
    const s = this.view.status;
    if (s.kind === 'unknown' || s.kind === 'reset_unknown')
      this.setStatus({ ...s, check: 'checking' });
    else if (!(s.kind === 'conflict' && !s.remote)) return;
    this.clearRecheck();
    this.busy = true;
    const read = await this.read();
    this.busy = false;
    if (this.disposed || this.view.phase !== 'ready') return;
    if (read.kind === 'signed_out') return this.setStatus({ kind: 'signed_out' });
    const now = this.view.status;
    if (read.kind !== 'ok') {
      if (now.kind === 'unknown' || now.kind === 'reset_unknown')
        this.setStatus({ ...now, check: 'failed' });
      return;
    }
    const remote = read.remote;
    if (now.kind === 'conflict') {
      const reset =
        !now.message && this.base !== null && remote.generation !== this.base.generation;
      return this.setStatus({ ...now, cause: reset ? 'reset' : now.cause, remote });
    }
    if (now.kind === 'unknown') return this.reconcileSave(now, remote);
    if (now.kind === 'reset_unknown') return this.reconcileReset(now, remote);
  }

  /** On focus: if nothing is unsaved, show another tab's or device's newer save. Read only. */
  async refresh(): Promise<void> {
    if (this.view.phase !== 'ready' || this.busy) return;
    if (this.view.status.kind !== 'saved' || this.differs() || !this.base) return;
    this.busy = true;
    const read = await this.read();
    this.busy = false;
    if (this.disposed || this.view.phase !== 'ready') return;
    if (read.kind === 'signed_out') return this.setStatus({ kind: 'signed_out' });
    const r = read.kind === 'ok' ? read.remote : null;
    const newer = r && (r.generation !== this.base.generation || r.revision !== this.base.revision);
    // Edits made while this read was in flight were held (edited() waits while busy). They are
    // never replaced: they are saved as usual against the base the page holds, so a newer save
    // elsewhere surfaces as a conflict (PR #89 review).
    if (this.view.status.kind !== 'saved' || this.differs() || !r || !newer)
      return this.edited(this.current ?? emptyAppState());
    this.adoptRemote(r, SYNC_TEXT.updatedElsewhere);
  }

  /** "Start fresh": resets the saved profile the page shows. Never repeated automatically. */
  async reset(): Promise<void> {
    if (this.view.phase !== 'ready' || this.busy || !this.base) return;
    const k = this.view.status.kind;
    if (k !== 'saved' && k !== 'unsaved' && k !== 'failed' && k !== 'reauthenticate') return;
    this.clearDebounce();
    const generation = this.base.generation;
    const previous = this.view.status;
    this.setStatus({ kind: 'resetting' });
    this.busy = true;
    const result = await this.write('DELETE', { generation });
    this.busy = false;
    if (this.disposed) return;
    switch (result.kind) {
      case 'committed':
        if (result.base.generation === generation)
          return this.resetUnknown(generation, DEFAULT_RECHECK_MS);
        this.base = result.base;
        this.saved = emptyAppState();
        this.current = this.saved;
        this.setStatus({ kind: 'saved' });
        this.cb.adopt(emptyAppState(), SYNC_TEXT.resetDone);
        return;
      case 'conflict':
        this.setStatus({
          kind: 'conflict',
          cause: 'changed',
          remote: null,
          message: SYNC_TEXT.resetNotDone,
        });
        return this.check();
      case 'signed_out':
        return this.setStatus({ kind: 'signed_out' });
      case 'reauthenticate':
        return this.setStatus({ kind: 'reauthenticate' });
      case 'refused':
        this.setStatus(previous.kind === 'reauthenticate' ? { kind: 'saved' } : previous);
        this.cb.notice(result.message);
        return this.edited(this.current ?? emptyAppState());
      case 'unknown':
        return this.resetUnknown(generation, result.recheckAfterMs);
    }
  }

  // --- internals -------------------------------------------------------------------------

  private differs(): boolean {
    if (!this.current || !this.saved) return false;
    return !sameDocument(storedForm(this.current), this.saved);
  }

  private async autosave() {
    if (this.view.phase !== 'ready' || this.busy || !this.base) return;
    const k = this.view.status.kind;
    if (k !== 'saved' && k !== 'unsaved') return;
    if (!this.differs()) return this.setStatus({ kind: 'saved' });
    await this.put(this.base);
  }

  private async put(base: Base) {
    if (!this.current) return;
    this.clearDebounce();
    this.clearRecheck();
    const intended = storedForm(this.current);
    this.setStatus({ kind: 'saving' });
    this.busy = true;
    const result = await this.write('PUT', { ...base, state: intended });
    this.busy = false;
    if (this.disposed) return;
    switch (result.kind) {
      case 'committed':
        if (
          result.base.generation !== base.generation ||
          result.base.revision !== base.revision + 1
        )
          return this.saveUnknown(base, intended, DEFAULT_RECHECK_MS);
        this.base = result.base;
        this.saved = intended;
        this.setStatus({ kind: 'saved' });
        // Edits made while this save was in flight are a new save, based on this one.
        return this.edited(this.current);
      case 'conflict':
        this.setStatus({ kind: 'conflict', cause: 'changed', remote: null });
        return this.check();
      case 'signed_out':
        return this.setStatus({ kind: 'signed_out' });
      case 'reauthenticate': // not a PUT answer; treat as a refusal
      case 'refused':
        return this.setStatus({
          kind: 'failed',
          message: result.kind === 'refused' ? result.message : SYNC_TEXT.failedGeneric,
        });
      case 'unknown':
        return this.saveUnknown(base, intended, result.recheckAfterMs);
    }
  }

  private saveUnknown(basedOn: Base, intended: AppState, recheckAfterMs: number) {
    this.setStatus({ kind: 'unknown', basedOn, intended, check: 'waiting' });
    this.scheduleRecheck(recheckAfterMs);
  }

  private resetUnknown(generation: string, recheckAfterMs: number) {
    this.setStatus({ kind: 'reset_unknown', generation, check: 'waiting', remote: null });
    this.scheduleRecheck(recheckAfterMs);
  }

  /** §5: what a re-read can establish after a save with an unknown outcome. */
  private reconcileSave(s: Extract<SaveStatus, { kind: 'unknown' }>, remote: Remote) {
    if (remote.generation !== s.basedOn.generation)
      return this.setStatus({ kind: 'conflict', cause: 'reset', remote });
    if (sameDocument(remote.state, s.intended)) {
      // A saved-state statement only: whether this request committed stays unknown.
      this.base = { generation: remote.generation, revision: remote.revision };
      this.saved = storedForm(remote.state);
      this.setStatus({ kind: 'saved', note: SYNC_TEXT.inSavedProfile });
      return this.edited(this.current ?? remote.state);
    }
    if (remote.revision === s.basedOn.revision)
      return this.setStatus({ ...s, check: 'undetermined' });
    return this.setStatus({ kind: 'conflict', cause: 'changed', remote });
  }

  /** A new generation holding the empty plan means a reset happened; otherwise ask the person. */
  private reconcileReset(s: Extract<SaveStatus, { kind: 'reset_unknown' }>, remote: Remote) {
    if (remote.generation !== s.generation && sameDocument(remote.state, emptyAppState()))
      return this.adoptRemote(remote, SYNC_TEXT.resetHappened);
    // Show the saved plan as it is now; the person decides whether to start fresh again.
    this.adoptRemote(remote);
    this.setStatus({ ...s, check: 'undetermined', remote });
  }

  /** Shows a saved version: the page's plan becomes it, and autosave resumes from it. */
  private adoptRemote(remote: Remote, notice?: string) {
    this.base = { generation: remote.generation, revision: remote.revision };
    this.saved = storedForm(remote.state);
    this.current = remote.state;
    this.setStatus({ kind: 'saved' });
    this.cb.adopt(remote.state, notice);
  }

  /** "Start fresh again" after an undetermined reset: resets the version the person now sees. */
  async resetShown(): Promise<void> {
    if (this.view.phase !== 'ready') return;
    const s = this.view.status;
    if (s.kind !== 'reset_unknown' || !s.remote) return;
    this.adoptRemote(s.remote);
    await this.reset();
  }

  private async read(): Promise<ReadResult> {
    let res: Response;
    try {
      res = await this.deps.fetch('/api/profile', {
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return { kind: 'unavailable' };
    }
    const body = await json(res);
    if (res.status === 200) {
      const parsed = readBody.safeParse(body);
      if (!parsed.success) return { kind: 'unavailable' };
      const state = appStateSchema.safeParse(parsed.data.state);
      if (!state.success) return { kind: 'unreadable' };
      return {
        kind: 'ok',
        remote: {
          generation: parsed.data.generation,
          revision: parsed.data.revision,
          state: state.data,
        },
      };
    }
    if (res.status === 401) return { kind: 'signed_out' };
    const code = errorBody.safeParse(body).data?.code;
    if (code === 'profile_unconfigured') return { kind: 'unconfigured' };
    if (code === 'profile_unreadable') return { kind: 'unreadable' };
    if (code === 'auth_unavailable') return { kind: 'auth_unavailable' };
    return { kind: 'unavailable' };
  }

  /** One write; classified conservatively (§2.5): only positive evidence is committed or not. */
  private async write(method: 'PUT' | 'DELETE', payload: unknown): Promise<WriteResult> {
    let res: Response;
    try {
      res = await this.deps.fetch('/api/profile', {
        method,
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      // Sent or not, a request that got no answer may still commit (aborting cancels nothing).
      return { kind: 'unknown', recheckAfterMs: DEFAULT_RECHECK_MS };
    }
    const body = await json(res);
    if (res.status === 200) {
      const ok = committedBody.safeParse(body);
      return ok.success
        ? {
            kind: 'committed',
            base: { generation: ok.data.generation, revision: ok.data.revision },
          }
        : { kind: 'unknown', recheckAfterMs: DEFAULT_RECHECK_MS };
    }
    const err = errorBody.safeParse(body);
    if (!err.success || err.data.outcome !== 'not_committed') {
      const after = err.success ? err.data.recheckAfterMs : undefined;
      return { kind: 'unknown', recheckAfterMs: after ?? DEFAULT_RECHECK_MS };
    }
    const { code } = err.data;
    if (res.status === 401) return { kind: 'signed_out' };
    if (res.status === 409 && code === 'conflict') return { kind: 'conflict' };
    if (res.status === 403 && code === 'reauthenticate') return { kind: 'reauthenticate' };
    const message =
      KNOWN_REFUSALS.has(code) && err.data.error ? err.data.error : SYNC_TEXT.failedGeneric;
    return { kind: 'refused', message };
  }

  private scheduleRecheck(ms: number) {
    this.clearRecheck();
    this.recheck = this.deps.setTimeout(() => {
      this.recheck = null;
      void this.check();
    }, ms);
  }

  private setStatus(status: SaveStatus) {
    this.setView({ phase: 'ready', status });
  }

  private setView(view: SyncView) {
    if (this.disposed) return;
    this.view = view;
    this.cb.changed(view);
  }

  private clearDebounce() {
    if (this.debounce !== null) this.deps.clearTimeout(this.debounce);
    this.debounce = null;
  }

  private clearRecheck() {
    if (this.recheck !== null) this.deps.clearTimeout(this.recheck);
    this.recheck = null;
  }

  private cancelTimers() {
    this.clearDebounce();
    this.clearRecheck();
  }
}
