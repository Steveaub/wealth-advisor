import { describe, expect, it } from 'vitest';
import { createDemoImport } from './fixtures';
const now = new Date('2026-10-16T12:00:00Z');
import { reconcile } from './reconcile';
import { revokeConnection } from './contracts';
describe('read-only contracts and reconciliation', () => {
  it('keeps emergency reserve distinct and does not count holdings twice', () => {
    const d = createDemoImport(now);
    const r = reconcile(d.userId, d.connections, d.batch, now);
    expect(r.emergencyCashCents).toBe(3000000);
    expect(r.eligiblePortfolioCents).toBe(41666667);
  });
  it('deduplicates same-provider and confirmed cross-provider overlap', () => {
    const d = createDemoImport(now);
    const a = d.batch.accounts[1];
    a.canonicalId = 'confirmed-brokerage';
    d.batch.accounts.push({
      ...a,
      id: 'overlap',
      sourceId: 'other-id',
      provider: 'plaid',
      connectionId: 'demo-bank',
    });
    const r = reconcile(d.userId, d.connections, d.batch, now);
    expect(r.eligiblePortfolioCents).toBe(41666667);
    expect(r.accounts[2].reason).toBe('Duplicate account');
  });
  it.each(['stale', 'missing', 'unreviewed', 'restricted', 'currency', 'negative'] as const)(
    'excludes %s values',
    (issue) => {
      const d = createDemoImport(now);
      const a = d.batch.accounts[1];
      if (issue === 'stale') a.asOf = '2020-01-01';
      if (issue === 'missing') a.balanceCents = null;
      if (issue === 'unreviewed') a.reviewed = false;
      if (issue === 'restricted') a.restricted = true;
      if (issue === 'currency') a.currency = 'EUR';
      if (issue === 'negative') a.balanceCents = -1;
      expect(reconcile(d.userId, d.connections, d.batch, now).eligiblePortfolioCents).toBe(0);
    },
  );
  it('does not return foreign-user metadata and honors revocation', () => {
    const d = createDemoImport(now);
    expect(reconcile('other-user', d.connections, d.batch, now).accounts).toEqual([]);
    d.connections[1] = revokeConnection(d.connections[1], d.userId, now);
    expect(reconcile(d.userId, d.connections, d.batch, now).eligiblePortfolioCents).toBe(0);
    expect(() => revokeConnection(d.connections[0], 'other')).toThrow('Not authorized');
  });
  it('permits a reviewed subset after disconnecting another source while preserving exclusion reasons', () => {
    const d = createDemoImport(now);
    d.connections[1] = revokeConnection(d.connections[1], d.userId, now);
    const r = reconcile(d.userId, d.connections, d.batch, now);
    expect(r.requiresReview).toBe(false);
    expect(r.emergencyCashCents).toBe(3000000);
    expect(r.eligiblePortfolioCents).toBe(0);
    expect(r.accounts[1].reason).toBe('Disconnected or unauthorized');
    d.connections[0] = revokeConnection(d.connections[0], d.userId, now);
    expect(reconcile(d.userId, d.connections, d.batch, now).requiresReview).toBe(true);
  });
});
it('dedupes source identity even when only one record has canonical mapping and excludes conflicting mappings', () => {
  const now = new Date();
  const d = createDemoImport(now);
  const a = d.batch.accounts[1];
  a.canonicalId = 'confirmed';
  d.batch.accounts.push({ ...a, id: 'again', canonicalId: undefined });
  expect(reconcile(d.userId, d.connections, d.batch, now).eligiblePortfolioCents).toBe(41666667);
  d.batch.accounts[2].canonicalId = 'confirmed';
  d.batch.accounts[2].classification = 'emergency';
  const r = reconcile(d.userId, d.connections, d.batch, now);
  expect(r.eligiblePortfolioCents).toBe(0);
  expect(r.emergencyCashCents).toBe(3000000);
});
it('does not inflate a transitive source-to-canonical duplicate chain', () => {
  const now = new Date();
  const d = createDemoImport(now);
  const a = d.batch.accounts[1];
  d.batch.accounts.push(
    { ...a, id: 'bridge', canonicalId: 'confirmed' },
    {
      ...a,
      id: 'other-provider',
      provider: 'plaid',
      connectionId: 'demo-bank',
      sourceId: 'other',
      canonicalId: 'confirmed',
    },
  );
  expect(reconcile(d.userId, d.connections, d.batch, now).eligiblePortfolioCents).toBe(41666667);
  d.batch.accounts.reverse();
  expect(reconcile(d.userId, d.connections, d.batch, now).eligiblePortfolioCents).toBe(41666667);
});
