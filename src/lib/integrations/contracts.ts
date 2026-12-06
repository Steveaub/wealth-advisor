export type Provider = 'plaid' | 'snaptrade';
/** 'excluded' is the person's decision to leave an account out of every total (e.g. everyday checking). */
export type Classification = 'emergency' | 'investment' | 'liability' | 'excluded' | 'unreviewed';
export interface Connection {
  id: string;
  userId: string;
  provider: Provider;
  status: 'active' | 'revoked' | 'unavailable';
  consent: readonly ('accounts:read' | 'holdings:read' | 'transactions:read')[];
  consentedAt: string;
  revokedAt?: string;
}
export interface Account {
  id: string;
  connectionId: string;
  userId: string;
  provider: Provider;
  sourceId: string;
  name: string;
  currency: string;
  balanceCents: number | null;
  asOf: string;
  classification: Classification;
  reviewed: boolean;
  restricted: boolean;
  /** Provider's own account type and subtype (e.g. Plaid 'depository' / 'savings'). Hints only. */
  providerType?: string;
  providerSubtype?: string;
  /** Explicit user-confirmed cross-provider identity; never derive from name or last four. */
  canonicalId?: string;
}
export interface Holding {
  id: string;
  accountId: string;
  userId: string;
  sourceId: string;
  symbol?: string;
  quantity: number | null;
  valueCents: number | null;
  currency: string;
  asOf: string;
}
export interface Transaction {
  id: string;
  accountId: string;
  userId: string;
  sourceId: string;
  /** Positive = outflow; negative = inflow. */
  amountCents: number;
  currency: string;
  date: string;
  pending: boolean;
}
export interface ImportBatch {
  accounts: Account[];
  holdings: Holding[];
  transactions: Transaction[];
  warnings: string[];
}
export function assertConsent(
  connection: Connection,
  userId: string,
  scope: Connection['consent'][number],
) {
  if (
    !userId ||
    connection.userId !== userId ||
    connection.status !== 'active' ||
    connection.revokedAt ||
    !connection.consent.includes(scope)
  ) {
    throw new Error('Connection is unavailable or not authorized');
  }
}
export function revokeConnection(
  connection: Connection,
  userId: string,
  now = new Date(),
): Connection {
  if (!userId || connection.userId !== userId) throw new Error('Not authorized');
  return { ...connection, status: 'revoked', consent: [], revokedAt: now.toISOString() };
}
export function cents(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const result = Math.round(value * 100);
  return Number.isSafeInteger(result) ? result : null;
}
