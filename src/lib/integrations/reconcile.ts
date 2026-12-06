import type { Account, Connection, ImportBatch } from './contracts';
export interface Reconciliation {
  emergencyCashCents: number;
  eligiblePortfolioCents: number;
  liabilityCents: number;
  accounts: { account: Account; included: boolean; reason: string }[];
  warnings: string[];
  requiresReview: boolean;
}
/** The person reviewed the account and chose to leave it out: a resolved exclusion. */
export const EXCLUDED = 'Excluded by you';
/** Account balance is the valuation; holdings are detail, never added a second time. */
export function reconcile(
  userId: string,
  connections: Connection[],
  batch: ImportBatch,
  now = new Date(),
  maxAgeDays = 7,
): Reconciliation {
  const result: Reconciliation = {
    emergencyCashCents: 0,
    eligiblePortfolioCents: 0,
    liabilityCents: 0,
    accounts: [],
    warnings: [...batch.warnings],
    requiresReview: false,
  };
  if (!userId || !Number.isFinite(now.getTime()) || !Number.isFinite(maxAgeDays) || maxAgeDays <= 0)
    throw new Error('Invalid reconciliation context');
  const ownedConnections = new Map(
    connections.filter((c) => c.userId === userId).map((c) => [c.id, c]),
  );
  const seen = new Set<string>();
  const parents = new Map<string, string>();
  const root = (key: string): string => {
    let current = key;
    while (parents.has(current) && parents.get(current) !== current)
      current = parents.get(current)!;
    return current;
  };
  const owned = batch.accounts.filter((a) => a.userId === userId);
  for (const a of owned) {
    const source = `${a.provider}:${a.sourceId}`;
    if (!parents.has(source)) parents.set(source, source);
    if (a.canonicalId) {
      const canonical = `canonical:${a.canonicalId}`;
      if (!parents.has(canonical)) parents.set(canonical, canonical);
      parents.set(root(source), root(canonical));
    }
  }
  const groupClasses = new Map<string, Set<string>>();
  for (const a of owned) {
    const identity = root(`${a.provider}:${a.sourceId}`);
    const classes = groupClasses.get(identity) ?? new Set<string>();
    classes.add(a.classification);
    groupClasses.set(identity, classes);
  }
  for (const account of batch.accounts) {
    // Never expose another user's metadata through an exclusion list.
    if (account.userId !== userId) continue;
    const connection = ownedConnections.get(account.connectionId);
    const age = now.getTime() - new Date(account.asOf).getTime();
    let reason = '';
    const identity = root(`${account.provider}:${account.sourceId}`);
    if (
      !connection ||
      connection.provider !== account.provider ||
      connection.status !== 'active' ||
      connection.revokedAt ||
      !connection.consent.includes('accounts:read')
    )
      reason = 'Disconnected or unauthorized';
    else if (!Number.isFinite(age) || age < 0 || age > maxAgeDays * 86400000)
      reason = 'Stale or invalid balance timestamp';
    else if (account.currency !== 'USD') reason = 'Currency conversion unavailable';
    else if (account.balanceCents === null || !Number.isSafeInteger(account.balanceCents))
      reason = 'Missing or invalid balance';
    else if (!account.reviewed || account.classification === 'unreviewed')
      reason = 'Review account classification and cross-provider overlap';
    else if (account.classification === 'excluded') reason = EXCLUDED;
    else if (account.restricted) reason = 'Restricted account';
    else if (groupClasses.get(identity)!.size > 1) reason = 'Conflicting duplicate classifications';
    else if (seen.has(identity)) reason = 'Duplicate account';
    else if (account.balanceCents < 0) reason = 'Negative balance requires review';
    if (!reason) {
      seen.add(identity);
      const value = account.balanceCents!;
      const key =
        account.classification === 'emergency'
          ? 'emergencyCashCents'
          : account.classification === 'investment'
            ? 'eligiblePortfolioCents'
            : 'liabilityCents';
      if (!Number.isSafeInteger(result[key] + value))
        reason = 'Balance total exceeds supported range';
      else result[key] += value;
    }
    // Preserve identity bridges even when this row duplicates an earlier source.
    if (reason === 'Duplicate account') seen.add(identity);
    result.accounts.push({
      account,
      included: !reason,
      reason: reason || 'Reviewed USD account balance',
    });
    // Duplicates and disconnected rows have a resolved exclusion, not an unresolved classification.
    if (
      reason &&
      reason !== 'Duplicate account' &&
      reason !== 'Disconnected or unauthorized' &&
      reason !== EXCLUDED
    )
      result.requiresReview = true;
  }
  if (!result.accounts.some((row) => row.included)) {
    result.requiresReview = true;
    result.warnings.push('No reviewed authorized accounts available; retain manual inputs.');
  }
  result.warnings.push(
    'Holdings are included in account balances and are not added separately. Unknown cross-provider overlap requires user review.',
  );
  return result;
}
