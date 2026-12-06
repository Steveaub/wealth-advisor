import { proposeFact, type FactField } from '@/lib/profile/facts';
import { assertConsent, type Account, type Classification, type Connection } from './contracts';
import type { Reconciliation } from './reconcile';

/**
 * Account review: the step between a provider import and the advisor's ledger. Imported
 * accounts arrive quarantined (unreviewed, restricted). Nothing here decides for the person:
 * a suggestion is a pre-selected choice they can change, and only their explicit decision lifts
 * the quarantine. Reviewed totals become provisional facts the person still confirms one by one.
 */

/**
 * A starting point from the provider's own type/subtype, never applied without the person.
 * Accounts whose role differs from person to person (checking, HSA, unknown) are left unreviewed
 * so the person has to choose.
 */
export function suggestClassification(
  account: Pick<Account, 'providerType' | 'providerSubtype'>,
): Classification {
  const type = account.providerType;
  const subtype = account.providerSubtype;
  if (type === 'credit' || type === 'loan') return 'liability';
  if (type === 'investment') return 'investment';
  if (type === 'depository' && subtype && EMERGENCY_SUBTYPES.has(subtype)) return 'emergency';
  return 'unreviewed';
}
const EMERGENCY_SUBTYPES = new Set(['savings', 'money market', 'cd', 'cash management']);

export interface ReviewDecision {
  accountId: string;
  classification: Classification;
}

/**
 * Applies the person's decisions. Fails closed: every decision must name one of this person's
 * accounts on an active, consented connection, and each account may be decided once per call.
 * Choosing 'unreviewed' puts the account back in quarantine. Undecided accounts are unchanged.
 */
export function applyAccountReview(
  userId: string,
  connections: readonly Connection[],
  accounts: readonly Account[],
  decisions: readonly ReviewDecision[],
): Account[] {
  if (!userId) throw new Error('Not authorized');
  const byId = new Map(accounts.filter((a) => a.userId === userId).map((a) => [a.id, a]));
  const decided = new Map<string, Classification>();
  for (const d of decisions) {
    const account = byId.get(d.accountId);
    // A foreign or unknown account is reported the same way, so nothing leaks about it.
    if (!account) throw new Error('Account not found');
    if (!CLASSIFICATIONS.has(d.classification)) throw new Error('Unsupported classification');
    if (decided.has(d.accountId)) throw new Error('Account decided twice');
    const connection = connections.find((c) => c.id === account.connectionId);
    if (!connection || connection.provider !== account.provider)
      throw new Error('Connection is unavailable or not authorized');
    assertConsent(connection, userId, 'accounts:read');
    decided.set(d.accountId, d.classification);
  }
  return accounts.map((a) => {
    const classification = a.userId === userId ? decided.get(a.id) : undefined;
    if (!classification) return a;
    const reviewed = classification !== 'unreviewed';
    return { ...a, classification, reviewed, restricted: !reviewed };
  });
}
const CLASSIFICATIONS = new Set<Classification>([
  'emergency',
  'investment',
  'liability',
  'excluded',
  'unreviewed',
]);

type ProposedFact = Parameters<typeof proposeFact>[1];

export interface ImportProposal {
  facts: ProposedFact[];
  /** Reviewed liability total; not mapped to a fact until debt treatment is decided. */
  liabilityCents: number;
  /** Why nothing was proposed, when nothing was. */
  blocked?: string;
}

/**
 * Turns a fully resolved reconciliation into provisional advisor facts. Proposes nothing while
 * any account still needs review (a partial total would understate savings), and never proposes
 * a total no account contributed to.
 */
export function proposeImportedFacts(
  reconciliation: Reconciliation,
  input: { connectionId: string; now: Date },
): ImportProposal {
  const liabilityCents = reconciliation.liabilityCents;
  if (reconciliation.requiresReview)
    return { facts: [], liabilityCents, blocked: 'Some accounts still need review.' };
  const facts: ProposedFact[] = [];
  const buckets: [Classification, FactField, number][] = [
    ['emergency', 'emergencySavings', reconciliation.emergencyCashCents],
    ['investment', 'eligibleInvestments', reconciliation.eligiblePortfolioCents],
  ];
  for (const [classification, field, total] of buckets) {
    const rows = reconciliation.accounts.filter(
      (r) => r.included && r.account.classification === classification,
    );
    if (!rows.length || total < 0) continue;
    // The oldest balance in the total is the date the whole total is known to be true.
    const asOf = rows
      .map((r) => r.account.asOf)
      .reduce((a, b) => (Date.parse(a) <= Date.parse(b) ? a : b));
    facts.push({
      id: `import_${field}_${input.now.getTime()}`,
      field,
      value: total,
      estimated: false,
      source: { kind: 'provider_import', ref: `connection:${input.connectionId}` },
      proposedBy: 'provider',
      provenance: 'provider_verified',
      evidence: `Total of ${rows.length} reviewed ${rows.length === 1 ? 'account' : 'accounts'}`,
      asOf,
    });
  }
  return facts.length
    ? { facts, liabilityCents }
    : { facts, liabilityCents, blocked: 'No reviewed savings or investment accounts.' };
}
