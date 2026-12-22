'use client';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useAccountMarker } from '@/components/auth/session-scope';
import { emptyAppState } from './contracts';
import { derive } from './derive';
import { NOTICES, STORAGE_KEY } from './persistence';
import { ProfileSync, SYNC_TEXT, type SyncView } from './profile-sync';
import { createAppReducer, initialStore, type AppAction } from './reducer';

const reducer = createAppReducer();

/** True when this browser holds plan notes from before accounts (kept, never loaded). */
function hasLegacyNotes() {
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== null;
  } catch {
    return false;
  }
}

export interface ProfileControls {
  view: SyncView;
  saveAgain(): void;
  keepSaved(): void;
  review(): void;
  check(): void;
  reload(): void;
  startFreshAgain(): void;
}

/**
 * The app store hook: one useReducer over AppState, with derived engine results memoized per
 * state.
 *
 * - Signed in (S3.3): the plan is loaded from and saved to the account through /api/profile by
 *   ProfileSync (profile-sync.ts). Nothing financial is kept in browser storage; unsaved changes
 *   live in page memory only. `profile` exposes the save state and the person's choices.
 * - Signed out: the plan stays in page memory only, as before (`profile` is null).
 * The pre-account localStorage notes are never loaded into an account.
 */
export function useAppStore() {
  const marker = useAccountMarker();
  const [store, dispatch] = useReducer(reducer, undefined, initialStore);
  const syncRef = useRef<ProfileSync | null>(null);
  // The layout remounts the page when the account changes, so the marker is fixed per mount.
  const [view, setView] = useState<SyncView | null>(() => (marker ? { phase: 'loading' } : null));
  // Counts saved plans adopted (load, another device's save, reset): the view remounts on each,
  // so no per-view state outlives the plan it belonged to.
  const [epoch, setEpoch] = useState(0);

  useEffect(() => {
    const legacy = hasLegacyNotes() ? [NOTICES.legacyKept] : [];
    if (!marker) {
      syncRef.current = null;
      dispatch({ type: 'hydrate', state: emptyAppState(), notices: legacy });
      return;
    }
    let first = true;
    const sync = new ProfileSync(
      {
        fetch: (...args) => window.fetch(...args),
        setTimeout: (fn, ms) => window.setTimeout(fn, ms),
        clearTimeout: (h) => window.clearTimeout(h as number),
      },
      {
        adopt: (state, notice) => {
          const notices = [...(first ? legacy : []), ...(notice ? [notice] : [])];
          first = false;
          dispatch({ type: 'hydrate', state, notices });
          setEpoch((e) => e + 1);
        },
        notice: (text) => dispatch({ type: 'notice', text }),
        changed: (v) => {
          setView(v);
          // No profile storage on this server: behave as signed out, and say so.
          if (v.phase === 'local_only') {
            first = false;
            dispatch({
              type: 'hydrate',
              state: emptyAppState(),
              notices: [...legacy, SYNC_TEXT.localOnly],
            });
          }
        },
      },
    );
    syncRef.current = sync;
    void sync.load();

    // Another tab or device may have saved: show it on return, if nothing here is unsaved.
    const onFocus = () => void sync.refresh();
    const onVisible = () => document.visibilityState === 'visible' && onFocus();
    // Leaving with unsaved or unconfirmed changes asks first; they exist only on this page.
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (sync.hasUnsavedWork()) e.preventDefault();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('beforeunload', onBeforeUnload);
      sync.dispose();
      syncRef.current = null;
    };
  }, [marker]);

  useEffect(() => {
    if (store.hydrated) syncRef.current?.edited(store.app);
  }, [store.hydrated, store.app]);

  /** Signed in, "Clear everything" resets the saved profile; signed out it clears the page. */
  const send = useCallback((action: AppAction) => {
    const sync = syncRef.current;
    if (action.type === 'clear' && sync && sync.getView().phase === 'ready') {
      void sync.reset();
      return;
    }
    dispatch(action);
  }, []);

  const profile = useMemo<ProfileControls | null>(() => {
    if (!view || view.phase === 'local_only') return null;
    const run = (fn: (s: ProfileSync) => unknown) => () => {
      const s = syncRef.current;
      if (s) void fn(s);
    };
    return {
      view,
      saveAgain: run((s) => s.saveAgain()),
      keepSaved: run((s) => s.keepSaved()),
      review: run((s) => s.review()),
      check: run((s) => s.check()),
      reload: run((s) => s.load()),
      startFreshAgain: run((s) => s.resetShown()),
    };
  }, [view]);

  const derived = useMemo(() => derive(store.app), [store.app]);
  return {
    app: store.app,
    notices: store.notices,
    derived,
    dispatch: send,
    hydrated: store.hydrated,
    profile,
    epoch,
  };
}
