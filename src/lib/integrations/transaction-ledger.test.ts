import { describe, expect, it } from 'vitest';
import { createDemoImport } from './fixtures';
import type { Transaction } from './contracts';
import {
  applyTransactionSync,
  createTransactionLedger,
  transactionLedgerView,
  type TransactionSyncPage,
} from './transaction-ledger';
const now = new Date('2026-10-16T12:00:00Z');
function context() {
  const d = createDemoImport(now);
  const connection = d.connections[0];
  const accounts = d.batch.accounts.filter((a) => a.connectionId === connection.id);
  return {
    userId: d.userId,
    connection,
    accounts,
    state: createTransactionLedger(d.userId, connection.id),
    fromCursor: null as string | null,
    syncedAt: now.toISOString(),
  };
}
function transaction(changes: Partial<Transaction> = {}): Transaction {
  const c = context();
  return {
    id: 'plaid:txn-1',
    accountId: c.accounts[0].id,
    userId: c.userId,
    sourceId: 'txn-1',
    amountCents: 1000,
    currency: 'USD',
    date: '2020-01-01',
    pending: false,
    ...changes,
  };
}
function page(changes: Partial<TransactionSyncPage> = {}): TransactionSyncPage {
  return {
    added: [transaction()],
    modified: [],
    removed: [],
    nextCursor: 'cursor-1',
    hasMore: false,
    ...changes,
  };
}
describe('atomic transaction ledger', () => {
  it('deduplicates exact IDs and committed cursor replay idempotently', () => {
    const c = context();
    const p = page({ added: [transaction(), transaction()] });
    const state = applyTransactionSync({ ...c, pages: [p] });
    expect(state.transactions).toHaveLength(1);
    expect(c.state.transactions).toEqual([]);
    expect(applyTransactionSync({ ...c, state, pages: [p] })).toBe(state);
    expect(state.cursor).toBe('cursor-1');
  });
  it('atomically applies pending-to-posted modification and removal', () => {
    const c = context();
    const pending = transaction({ pending: true });
    const state = applyTransactionSync({ ...c, pages: [page({ added: [pending] })] });
    expect(transactionLedgerView(state, c.userId, now).posted).toHaveLength(0);
    const posted = applyTransactionSync({
      ...c,
      state,
      fromCursor: state.cursor,
      pages: [page({ added: [], modified: [transaction()], nextCursor: 'cursor-2' })],
    });
    expect(transactionLedgerView(posted, c.userId, now).pending).toHaveLength(0);
    expect(transactionLedgerView(posted, c.userId, now).posted).toHaveLength(1);
    const removed = applyTransactionSync({
      ...c,
      state: posted,
      fromCursor: posted.cursor,
      pages: [
        page({
          added: [],
          removed: [{ id: pending.id, accountId: pending.accountId, userId: c.userId }],
          nextCursor: 'cursor-3',
        }),
      ],
    });
    expect(removed.transactions).toEqual([]);
  });
  it('handles provider pending replacement via new ID plus removal rather than duplicate spending', () => {
    const c = context();
    const pending = transaction({ pending: true });
    const state = applyTransactionSync({
      ...c,
      pages: [
        page({ added: [pending], hasMore: true }),
        page({
          added: [transaction({ id: 'plaid:posted', sourceId: 'posted' })],
          removed: [pending],
          nextCursor: 'cursor-2',
        }),
      ],
    });
    expect(state.transactions).toHaveLength(1);
    expect(state.transactions[0].pending).toBe(false);
  });
  it('uses sync freshness, preserving legitimate old history and exposing partial/stale data', () => {
    const c = context();
    const state = applyTransactionSync({ ...c, pages: [page()] });
    expect(transactionLedgerView(state, c.userId, now).stale).toBe(false);
    expect(transactionLedgerView(state, c.userId, new Date('2026-11-01')).stale).toBe(true);
    const partial = applyTransactionSync({ ...c, pages: [page({ hasMore: true })] });
    expect(partial.lastSuccessfulSync).toBe(null);
    expect(transactionLedgerView(partial, c.userId, now).warnings).toHaveLength(2);
  });
  it.each(['user', 'account', 'connection', 'removed', 'state'] as const)(
    'rejects foreign %s without mutating or leaking data',
    (type) => {
      const c = context();
      const p = page();
      if (type === 'user') p.added[0].userId = 'secret-foreign-user';
      if (type === 'account') p.added[0].accountId = 'secret-foreign-account';
      if (type === 'connection') c.accounts[0].connectionId = 'secret-foreign-connection';
      if (type === 'removed')
        p.removed.push({ id: 'secret-foreign-txn', accountId: 'foreign', userId: c.userId });
      if (type === 'state') c.state.userId = 'secret-foreign-user';
      const before = JSON.stringify(c.state);
      expect(() => applyTransactionSync({ ...c, pages: [p] })).toThrow(
        'Invalid or unauthorized transaction batch',
      );
      expect(JSON.stringify(c.state)).toBe(before);
    },
  );
  it('fails a late invalid page atomically and rejects conflicting duplicate IDs', () => {
    const c = context();
    expect(() =>
      applyTransactionSync({
        ...c,
        pages: [
          page({ hasMore: true }),
          page({ added: [transaction({ amountCents: NaN })], nextCursor: 'cursor-2' }),
        ],
      }),
    ).toThrow();
    expect(c.state.transactions).toEqual([]);
    expect(c.state.cursor).toBe(null);
    expect(() =>
      applyTransactionSync({
        ...c,
        pages: [page({ added: [transaction(), transaction({ amountCents: 999 })] })],
      }),
    ).toThrow();
  });
  it('rejects cursor races and revoked consent; views cannot reveal another user', () => {
    const c = context();
    const state = applyTransactionSync({ ...c, pages: [page()] });
    expect(() =>
      applyTransactionSync({
        ...c,
        state,
        pages: [page({ added: [transaction({ amountCents: 2 })], nextCursor: 'cursor-2' })],
      }),
    ).toThrow();
    expect(() => transactionLedgerView(state, 'foreign', now)).toThrow('unauthorized');
    c.connection.status = 'revoked';
    expect(() => applyTransactionSync({ ...c, pages: [page()] })).toThrow('not authorized');
  });
});
it('refreshes successful synchronization on a terminal no-change same-cursor poll only', () => {
  const c = context();
  const state = applyTransactionSync({ ...c, pages: [page()] });
  const empty = page({ added: [], nextCursor: state.cursor! });
  const syncedAt = '2026-10-17T12:00:00Z';
  const refreshed = applyTransactionSync({
    ...c,
    state,
    fromCursor: state.cursor,
    syncedAt,
    pages: [empty],
  });
  expect(refreshed.cursor).toBe(state.cursor);
  expect(refreshed.transactions).toEqual(state.transactions);
  expect(refreshed.lastSuccessfulSync).toBe(syncedAt);
  expect(() =>
    applyTransactionSync({
      ...c,
      state,
      fromCursor: state.cursor,
      pages: [{ ...empty, hasMore: true }],
    }),
  ).toThrow();
  expect(() =>
    applyTransactionSync({
      ...c,
      state,
      fromCursor: state.cursor,
      pages: [{ ...empty, added: [transaction()] }],
    }),
  ).toThrow();
});
