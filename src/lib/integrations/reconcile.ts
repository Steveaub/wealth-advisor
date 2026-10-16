import type { Account, Connection, ImportBatch } from './contracts';
export interface Reconciliation {
  emergencyCashCents: number; eligiblePortfolioCents: number; liabilityCents: number;
  accounts: { account: Account; included: boolean; reason: string }[];
  warnings: string[]; requiresReview: boolean;
}
/** Account balance is the valuation; holdings are detail, never added a second time. */
export function reconcile(userId: string, connections: Connection[], batch: ImportBatch, now = new Date(), maxAgeDays = 7): Reconciliation {
  const result: Reconciliation = { emergencyCashCents: 0, eligiblePortfolioCents: 0, liabilityCents: 0, accounts: [], warnings: [...batch.warnings], requiresReview: false };
  if (!userId || !Number.isFinite(now.getTime()) || !Number.isFinite(maxAgeDays) || maxAgeDays <= 0) throw new Error('Invalid reconciliation context');
  const ownedConnections = new Map(connections.filter(c => c.userId === userId).map(c => [c.id, c]));
  const seen = new Set<string>();
  const canonicalClasses = new Map<string, Set<string>>();
  for (const a of batch.accounts.filter(a => a.userId === userId && a.canonicalId)) {
    const classes = canonicalClasses.get(a.canonicalId!) ?? new Set<string>();
    classes.add(a.classification); canonicalClasses.set(a.canonicalId!, classes);
  }
  for (const account of batch.accounts) {
    // Never expose another user's metadata through an exclusion list.
    if (account.userId !== userId) continue;
    const connection = ownedConnections.get(account.connectionId);
    const age = now.getTime() - new Date(account.asOf).getTime();
    let reason = '';
    const identities = [`${account.provider}:${account.sourceId}`, ...(account.canonicalId ? [`canonical:${account.canonicalId}`] : [])];
    if (!connection || connection.provider !== account.provider || connection.status !== 'active' || connection.revokedAt || !connection.consent.includes('accounts:read')) reason = 'Disconnected or unauthorized';
    else if (!Number.isFinite(age) || age < 0 || age > maxAgeDays * 86400000) reason = 'Stale or invalid balance timestamp';
    else if (account.currency !== 'USD') reason = 'Currency conversion unavailable';
    else if (account.balanceCents === null || !Number.isSafeInteger(account.balanceCents)) reason = 'Missing or invalid balance';
    else if (!account.reviewed || account.classification === 'unreviewed') reason = 'Review account classification and cross-provider overlap';
    else if (account.restricted) reason = 'Restricted account';
    else if (account.canonicalId && canonicalClasses.get(account.canonicalId)!.size > 1) reason = 'Conflicting duplicate classifications';
    else if (identities.some(id => seen.has(id))) reason = 'Duplicate account';
    else if (account.balanceCents < 0) reason = 'Negative balance requires review';
    if (!reason) {
      identities.forEach(id => seen.add(id));
      const value = account.balanceCents!;
      const key = account.classification === 'emergency' ? 'emergencyCashCents' : account.classification === 'investment' ? 'eligiblePortfolioCents' : 'liabilityCents';
      if (!Number.isSafeInteger(result[key] + value)) reason = 'Balance total exceeds supported range';
      else result[key] += value;
    }
    // Preserve identity bridges even when this row duplicates an earlier source.
    if (reason === 'Duplicate account') identities.forEach(id => seen.add(id));
    result.accounts.push({ account, included: !reason, reason: reason || 'Reviewed USD account balance' });
    if (reason) result.requiresReview = true;
  }
  if (!result.accounts.length) { result.requiresReview = true; result.warnings.push('No authorized accounts available'); }
  result.warnings.push('Holdings are included in account balances and are not added separately. Unknown cross-provider overlap requires user review.');
  return result;
}
