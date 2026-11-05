import { FORMULA_VERSION, money } from './contracts';

/** Monthly amounts in integer cents; null means the person has not given it (never zero). */
export interface CashflowInput {
  incomeCents: number | null;
  necessitiesCents: number | null;
  committedCents: number | null;
  /** 0 when the payment is already inside listed costs. */
  separateDebtPaymentsCents: number | null;
  diningCents: number | null;
  travelCents: number | null;
}

export type CashflowPart = 'committed' | 'separateDebtPayments' | 'dining' | 'travel';

export interface CashflowResult {
  /** blocked: income or necessities missing; preliminary: another spending part missing. */
  status: 'complete' | 'preliminary' | 'blocked';
  missing: CashflowPart[];
  knownSpendingCents: number;
  spendingCents: number | null;
  /** Negative when spending exceeds income. */
  roomCents: number | null;
  /** Shown only with a "preliminary" label. */
  roomBeforeMissingCents: number;
  setAsideCents: number | null;
  unassignedRoomCents: number | null;
  setAsideExceedsRoom: boolean | null;
  formulaVersion: string;
}

const PARTS: [CashflowPart, keyof CashflowInput][] = [
  ['committed', 'committedCents'],
  ['separateDebtPayments', 'separateDebtPaymentsCents'],
  ['dining', 'diningCents'],
  ['travel', 'travelCents'],
];

/** Today: money in, money out and room. Missing spending parts are named, never treated as 0. */
export function calculateCashflow(
  input: CashflowInput,
  setAsideCents: number | null,
): CashflowResult {
  const missing = PARTS.filter(([, key]) => input[key] === null).map(([part]) => part);
  const known = money(
    PARTS.reduce((sum, [, key]) => sum + (input[key] ?? 0), input.necessitiesCents ?? 0),
  );
  const unknown = {
    spendingCents: null,
    roomCents: null,
    unassignedRoomCents: null,
    setAsideExceedsRoom: null,
  };
  const base = {
    missing,
    knownSpendingCents: known,
    setAsideCents,
    formulaVersion: FORMULA_VERSION,
  };
  if (input.incomeCents === null || input.necessitiesCents === null)
    return { ...base, ...unknown, status: 'blocked', roomBeforeMissingCents: 0 };
  const room = input.incomeCents - known;
  if (missing.length)
    return { ...base, ...unknown, status: 'preliminary', roomBeforeMissingCents: room };
  return {
    ...base,
    status: 'complete',
    spendingCents: known,
    roomCents: room,
    roomBeforeMissingCents: room,
    unassignedRoomCents: setAsideCents === null ? null : room - setAsideCents,
    setAsideExceedsRoom: setAsideCents === null ? null : setAsideCents > room,
  };
}
