import type { Metadata } from 'next';
import { Fragment } from 'react';
import { cookies } from 'next/headers';
import { AccountLink } from '@/components/auth/account-link';
import { SessionScope } from '@/components/auth/session-scope';
import { authConfig } from '@/lib/supabase/config';
import { accountMarker, currentClaims } from '@/lib/supabase/server';
import './globals.css';
export const metadata: Metadata = {
  title: 'Wealth Advisor — Your money, measured in freedom',
  description: 'Explore financial freedom with transparent models and fictional demo data.',
};

/** The signed-in account's opaque marker, or null. Never throws: pages handle missing config. */
async function signedInMarker(): Promise<string | null> {
  // Reading cookies first keeps every page request-time rendered: pages differ per person, so
  // none may be prerendered or served from a shared cache.
  await cookies();
  if (!authConfig()) return null;
  try {
    const claims = await currentClaims();
    return claims?.sub ? accountMarker(claims.sub) : null;
  } catch {
    return null;
  }
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const marker = await signedInMarker();
  return (
    <html lang="en">
      <body>
        <SessionScope marker={marker}>
          {marker ? <AccountLink /> : null}
          {/* A different account (or signing out) remounts the page: no in-memory state carries over. */}
          <Fragment key={marker ?? 'signed-out'}>{children}</Fragment>
        </SessionScope>
      </body>
    </html>
  );
}
