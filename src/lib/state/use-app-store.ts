'use client';
import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import type { StateStore } from './contracts';
import { derive } from './derive';
import { tabStateKey, useAccountMarker } from '@/components/auth/session-scope';
import { MemoryStateStore, NOTICES, STORAGE_KEY, createStateStore } from './persistence';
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

/**
 * The app store hook: one useReducer over AppState, loaded from and saved to the validated
 * browser store, with derived engine results memoized per state.
 *
 * S2 interim containment (until S3 saves plans to the account): the plan is kept in this tab's
 * sessionStorage under the signed-in account's own key, so it survives a reload but never another
 * account, a new tab or signing out (session-scope.tsx). The pre-account localStorage notes are
 * never loaded into an account. Without a signed-in account the plan stays in page memory only.
 */
export function useAppStore() {
  const marker = useAccountMarker();
  const [store, dispatch] = useReducer(reducer, undefined, initialStore);
  const persistence = useRef<StateStore | null>(null);

  useEffect(() => {
    // Notices raised while loading arrive with the hydrated state; later ones are dispatched.
    let notices: string[] | null = [];
    const notify = (n: string) =>
      notices ? notices.push(n) : dispatch({ type: 'notice', text: n });
    const s = marker
      ? createStateStore(
          () => (typeof window === 'undefined' ? undefined : window.sessionStorage),
          notify,
          tabStateKey(marker),
        )
      : new MemoryStateStore();
    persistence.current = s;
    const loaded = s.load();
    if (hasLegacyNotes()) notices.push(NOTICES.legacyKept);
    dispatch({ type: 'hydrate', state: loaded ?? initialStore().app, notices });
    notices = null;
  }, [marker]);

  useEffect(() => {
    if (store.hydrated) persistence.current?.save(store.app);
  }, [store.hydrated, store.app]);

  const send = useCallback((action: AppAction) => {
    if (action.type === 'clear') persistence.current?.clear();
    dispatch(action);
  }, []);

  const derived = useMemo(() => derive(store.app), [store.app]);
  return {
    app: store.app,
    notices: store.notices,
    derived,
    dispatch: send,
    hydrated: store.hydrated,
  };
}
