import { proposeFact, type FactField } from '@/lib/profile/facts';
import { assertConsent, type Account, type Classification, type Connection } from './contracts';
import { EXCLUDED, type Reconciliation } from './reconcile';

/**
 * Account review: the step between a provider import and the advisor's ledger. Imported
 * accounts arrive quarantined (unreviewed, restricted). Nothing here decides for the person:
 * a suggestion is a pre-selected choice they can change, and only their explicit decision lifts
 * the quarantine. Reviewed totals become provisional facts the person still confirms one by one.
 */

/**
 * What kind of money an account holds, from the provider's own type/subtype. The advisor's facts
 * only have two asset buckets (emergency savings and eligible investments), so roles that neither
 * bucket can represent honestly are kept out of both until the model can represent them.
 */
export type AccountRole =
  | 'operating_cash' // everyday checking: pays the bills, not a reserve
  | 'liquid_reserve' // savings, money market, cash management
  | 'term_deposit' // CD: early-withdrawal penalty and maturity date
  | 'retirement' // IRA, 401(k) and similar: tax-advantaged, withdrawal restrictions
  | 'taxable_investment' // brokerage and similar readily accessible investments
  | 'healthcare_restricted' // HSA: for qualified medical spending
  | 'liability' // credit cards and loans
  | 'unknown';

const RETIREMENT_SUBTYPES = new Set([
  '401a',
  '401k',
  '403b',
  '457b',
  'ira',
  'roth',
  'roth 401k',
  'sep ira',
  'simple ira',
  'sarsep',
  'keogh',
  'pension',
  'profit sharing plan',
  'retirement',
  'thrift savings plan',
  'non-taxable brokerage account',
]);
const LIQUID_SUBTYPES = new Set(['savings', 'money market', 'cash management']);
const TAXABLE_SUBTYPES = new Set(['brokerage', 'mutual fund']);

export function accountRole(
  account: Pick<Account, 'providerType' | 'providerSubtype'>,
): AccountRole {
  const type = account.providerType;
  const subtype = account.providerSubtype ?? '';
  if (type === 'credit' || type === 'loan') return 'liability';
  if (subtype === 'hsa') return 'healthcare_restricted';
  if (type === 'depository') {
    if (subtype === 'checking') return 'operating_cash';
    if (subtype === 'cd') return 'term_deposit';
    if (LIQUID_SUBTYPES.has(subtype)) return 'liquid_reserve';
  }
  if (type === 'investment') {
    if (RETIREMENT_SUBTYPES.has(subtype)) return 'retirement';
    if (TAXABLE_SUBTYPES.has(subtype)) return 'taxable_investment';
  }
  return 'unknown';
}

/**
 * The choices a person may make for each role; the first is the suggestion. Roles the advisor's
 * buckets cannot represent (operating cash, CDs, retirement, HSA, unknown) may only be excluded:
 * counting a CD or a 401(k) as an emergency reserve, or retirement money as readily accessible,
 * would overstate what the person can actually use. Liabilities stay a separate total.
 */
export const ALLOWED: Record<AccountRole, readonly Classification[]> = {
  operating_cash: ['excluded'],
  liquid_reserve: ['emergency', 'excluded'],
  term_deposit: ['excluded'],
  retirement: ['excluded'],
  taxable_investment: ['investment', 'excluded'],
  healthcare_restricted: ['excluded'],
  liability: ['liability', 'excluded'],
  unknown: ['excluded'],
};

/** Why an account is suggested as it is, for the review screen. */
export const ROLE_NOTES: Record<AccountRole, string> = {
  operating_cash: 'Operating cash for everyday bills; not counted as an emergency reserve.',
  liquid_reserve: 'Readily available savings; can count toward the emergency reserve.',
  term_deposit:
    'Certificate of deposit: early withdrawal can cost a penalty, so it is not counted as a liquid reserve.',
  retirement:
    'Retirement account: withdrawal limits and taxes apply, so it is not counted as readily accessible investments yet.',
  taxable_investment: 'Readily accessible investments.',
  healthcare_restricted: 'Health savings account: meant for medical costs, so it is not counted.',
  liability: 'Debt: kept as a separate total, not yet part of the plan.',
  unknown: 'Account type not recognised: left out until it can be reviewed properly.',
};

/** A starting point the person reviews; never applied without them. */
export function suggestClassification(
  account: Pick<Account, 'providerType' | 'providerSubtype'>,
): Classification {
  return ALLOWED[accountRole(account)][0];
}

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
    if (
      d.classification !== 'unreviewed' &&
      !ALLOWED[accountRole(account)].includes(d.classification)
    )
      throw new Error('Classification not allowed for this account type');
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
const RESOLVED = new Set([EXCLUDED, 'Duplicate account', 'Disconnected or unauthorized']);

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
  // Excluded, duplicate and disconnected rows are resolved; anything else (unreviewed, stale,
  // missing balance, unsupported currency, overflow) still needs the person.
  const unresolved = reconciliation.accounts.some((r) => !r.included && !RESOLVED.has(r.reason));
  if (unresolved) return { facts: [], liabilityCents, blocked: 'Some accounts still need review.' };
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
