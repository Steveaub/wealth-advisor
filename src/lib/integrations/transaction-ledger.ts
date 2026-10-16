import { assertConsent, type Account, type Connection, type Transaction } from './contracts';
export interface TransactionLedger {
  userId: string;
  connectionId: string;
  cursor: string | null;
  transactions: Transaction[];
  lastSuccessfulSync: string | null;
  historyComplete: boolean;
}
export interface TransactionSyncPage {
  added: Transaction[];
  modified: Transaction[];
  removed: { id: string; accountId: string; userId: string }[];
  nextCursor: string;
  hasMore: boolean;
}
export function createTransactionLedger(userId: string, connectionId: string): TransactionLedger {
  if (!userId || !connectionId) throw new Error('Invalid transaction context');
  return {
    userId,
    connectionId,
    cursor: null,
    transactions: [],
    lastSuccessfulSync: null,
    historyComplete: false,
  };
}
/** Pure atomic update: validate every page before returning a new state; persist result + cursor together. */
export function applyTransactionSync(input: {
  userId: string;
  connection: Connection;
  accounts: Account[];
  state: TransactionLedger;
  fromCursor: string | null;
  pages: TransactionSyncPage[];
  syncedAt: string;
}): TransactionLedger {
  const { userId, connection, accounts, state, pages, syncedAt } = input;
  assertConsent(connection, userId, 'transactions:read');
  const fail = () => {
    throw new Error('Invalid or unauthorized transaction batch');
  };
  if (
    state.userId !== userId ||
    state.connectionId !== connection.id ||
    !Number.isFinite(Date.parse(syncedAt)) ||
    !pages.length ||
    pages.length > 20
  )
    fail();
  if (state.lastSuccessfulSync && Date.parse(syncedAt) < Date.parse(state.lastSuccessfulSync))
    fail();
  const accountIds = new Set<string>();
  for (const a of accounts) {
    if (
      a.userId !== userId ||
      a.connectionId !== connection.id ||
      a.provider !== connection.provider
    )
      fail();
    accountIds.add(a.id);
  }
  const owners = new Map<string, string>();
  const validateIdentity = (t: { id: string; accountId: string; userId: string }) => {
    if (!t.id || t.userId !== userId || !accountIds.has(t.accountId)) fail();
    if (owners.has(t.id) && owners.get(t.id) !== t.accountId) fail();
    owners.set(t.id, t.accountId);
  };
  const validate = (t: Transaction) => {
    validateIdentity(t);
    if (
      !t.sourceId ||
      !Number.isSafeInteger(t.amountCents) ||
      !/^[A-Z]{3}$/.test(t.currency) ||
      typeof t.pending !== 'boolean' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(t.date) ||
      !Number.isFinite(Date.parse(t.date)) ||
      new Date(t.date).toISOString().slice(0, 10) !== t.date
    )
      fail();
  };
  const stable = (t: Transaction) =>
    JSON.stringify([
      t.id,
      t.accountId,
      t.userId,
      t.sourceId,
      t.amountCents,
      t.currency,
      t.date,
      t.pending,
    ]);
  const records = new Map<string, Transaction>();
  for (const t of state.transactions) {
    validate(t);
    if (records.has(t.id) && stable(records.get(t.id)!) !== stable(t)) fail();
    records.set(t.id, { ...t });
  }
  let previousCursor = input.fromCursor;
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    if (
      !Array.isArray(page.added) ||
      !Array.isArray(page.modified) ||
      !Array.isArray(page.removed) ||
      typeof page.nextCursor !== 'string' ||
      !page.nextCursor ||
      typeof page.hasMore !== 'boolean' ||
      (i < pages.length - 1 && !page.hasMore) ||
      (page.nextCursor === previousCursor &&
        (page.hasMore ||
          page.added.length > 0 ||
          page.modified.length > 0 ||
          page.removed.length > 0))
    )
      fail();
    for (const rows of [page.added, page.modified]) {
      const withinOperation = new Map<string, string>();
      for (const t of rows) {
        validate(t);
        const signature = stable(t);
        if (withinOperation.has(t.id) && withinOperation.get(t.id) !== signature) fail();
        withinOperation.set(t.id, signature);
        records.set(t.id, { ...t });
      }
    }
    for (const removed of page.removed) {
      validateIdentity(removed);
      records.delete(removed.id);
    }
    previousCursor = page.nextCursor;
  }
  const transactions = [...records.values()].sort((a, b) => a.id.localeCompare(b.id));
  if (input.fromCursor !== state.cursor) {
    // A retried committed batch is harmless only if its complete resulting ledger is identical.
    const current = [...state.transactions].sort((a, b) => a.id.localeCompare(b.id));
    if (
      previousCursor === state.cursor &&
      JSON.stringify(transactions.map(stable)) === JSON.stringify(current.map(stable))
    )
      return state;
    fail();
  }
  const complete = !pages[pages.length - 1].hasMore;
  return {
    ...state,
    cursor: previousCursor,
    transactions,
    historyComplete: complete,
    lastSuccessfulSync: complete ? syncedAt : state.lastSuccessfulSync,
  };
}
/** Old transaction dates are valid history. Freshness is the last successful full sync, not trade date. */
export function transactionLedgerView(
  state: TransactionLedger,
  userId: string,
  now = new Date(),
  maxAgeDays = 7,
) {
  if (
    !userId ||
    state.userId !== userId ||
    state.transactions.some((t) => t.userId !== userId) ||
    !Number.isFinite(now.getTime()) ||
    !Number.isFinite(maxAgeDays) ||
    maxAgeDays <= 0
  )
    throw new Error('Invalid or unauthorized transaction context');
  const age = state.lastSuccessfulSync ? now.getTime() - Date.parse(state.lastSuccessfulSync) : NaN;
  const stale = !Number.isFinite(age) || age < 0 || age > maxAgeDays * 86400000;
  return {
    posted: state.transactions.filter((t) => !t.pending).map((t) => ({ ...t })),
    pending: state.transactions.filter((t) => t.pending).map((t) => ({ ...t })),
    stale,
    warnings: [
      ...(stale
        ? [
            'Transaction sync is stale or unavailable; historical records are not current monitoring.',
          ]
        : []),
      ...(!state.historyComplete
        ? [
            'Transaction history is partial; complete synchronization before drawing spending conclusions.',
          ]
        : []),
    ],
  };
}
