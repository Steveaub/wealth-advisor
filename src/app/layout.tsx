import type { Metadata } from 'next';
import { AccountLink } from '@/components/auth/account-link';
import './globals.css';
export const metadata: Metadata = {
  title: 'Wealth Advisor — Your money, measured in freedom',
  description: 'Explore financial freedom with transparent models and fictional demo data.',
};
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <AccountLink />
        {children}
      </body>
    </html>
  );
}
