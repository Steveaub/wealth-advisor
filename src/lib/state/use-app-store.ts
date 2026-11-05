'use client';
import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react';
import type { StateStore } from './contracts';
import { derive } from './derive';
import { createStateStore } from './persistence';
import { createAppReducer, initialStore, type AppAction } from './reducer';

const reducer = createAppReducer();

/**
 * The app store hook: one useReducer over AppState, loaded from and saved to the validated
 * browser store, with derived engine results memoized per state.
 */
export function useAppStore() {
  const [store, dispatch] = useReducer(reducer, undefined, initialStore);
  const persistence = useRef<StateStore | null>(null);

  useEffect(() => {
    // Notices raised while loading arrive with the hydrated state; later ones are dispatched.
    let notices: string[] | null = [];
    const s = createStateStore(
      () => (typeof window === 'undefined' ? undefined : window.localStorage),
      (n) => (notices ? notices.push(n) : dispatch({ type: 'notice', text: n })),
    );
    persistence.current = s;
    const loaded = s.load();
    dispatch({ type: 'hydrate', state: loaded ?? initialStore().app, notices });
    notices = null;
  }, []);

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
