'use client';
import { createContext, useContext, useEffect } from 'react';

/**
 * Browser-state containment (docs/AUTH_PERSISTENCE_PLAN.md). Since S3.3 a signed-in plan is saved
 * to the account and kept in page memory only; no financial data is in browser storage.
 *
 * - Every known sign-in state removes the S2 interim per-tab plan copies (sessionStorage keys
 *   under TAB_STATE_PREFIX) left by earlier versions.
 * - Account changed in another tab: every page load announces the current account through a
 *   localStorage key; tabs still showing a different account clear their copies and reload, so a
 *   stale tab can't keep displaying, or later save, another account's plan.
 * - Unknown (marker undefined: Auth could not answer, a transient failure): nothing is cleared,
 *   announced or loaded. The page says sign-in could not be confirmed; a later page load decides.
 * - The pre-account browser notes (`wealth-advisor:state` in localStorage) are never read, written
 *   or deleted here; S3 asks the person what to do with them.
 */
export const TAB_STATE_PREFIX = 'wealth-advisor:state:account:';
export const ACTIVE_ACCOUNT_KEY = 'wealth-advisor:active-account';
const SIGNED_OUT = 'signed-out';

const AccountMarker = createContext<string | null>(null);

/** The signed-in account's opaque marker, or null when signed out. */
export const useAccountMarker = () => useContext(AccountMarker);

/** Removes every account's plan copy from this tab. */
export function clearTabState(storage: Pick<Storage, 'length' | 'key' | 'removeItem'>) {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(TAB_STATE_PREFIX)) keys.push(key);
  }
  for (const key of keys) storage.removeItem(key);
}

function safely(run: () => void) {
  try {
    run();
  } catch {
    // Storage unavailable: the plan is then kept in page memory only (use-app-store.ts).
  }
}

export function SessionScope({
  marker,
  children,
}: {
  marker: string | null | undefined;
  children: React.ReactNode;
}) {
  useEffect(() => {
    // An outage is not a sign-out: keep every account's copy and tell no other tab anything.
    if (marker === undefined) return;
    const current = marker ?? SIGNED_OUT;
    safely(() => {
      // S3.3: plans are saved to the account, so no tab copy is kept for anyone.
      clearTabState(sessionStorage);
      if (localStorage.getItem(ACTIVE_ACCOUNT_KEY) !== current)
        localStorage.setItem(ACTIVE_ACCOUNT_KEY, current);
    });

    // Another tab loaded a page for a different account (or signed out): drop this tab's view.
    const reset = () => {
      safely(() => clearTabState(sessionStorage));
      window.location.reload();
    };
    const check = () =>
      safely(() => {
        const active = localStorage.getItem(ACTIVE_ACCOUNT_KEY);
        if (active !== null && active !== current) reset();
      });
    const onStorage = (e: StorageEvent) => {
      if (e.key === ACTIVE_ACCOUNT_KEY && e.newValue !== null && e.newValue !== current) reset();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') check();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [marker]);

  return (
    <AccountMarker.Provider value={marker ?? null}>
      {marker === undefined ? (
        <p role="alert">
          We couldn’t check your sign-in just now. Your session on this device was not cleared and
          nothing in this tab was deleted. Reload the page in a moment.
        </p>
      ) : null}
      {children}
    </AccountMarker.Provider>
  );
}
