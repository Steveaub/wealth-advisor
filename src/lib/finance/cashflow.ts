import { FORMULA_VERSION } from './contracts';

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
  roomCents: number | null;
  /** Shown only with a "preliminary" label. */
  roomBeforeMissingCents: number;
  setAsideCents: number | null;
  unassignedRoomCents: number | null;
  setAsideExceedsRoom: boolean | null;
  formulaVersion: string;
}

/** B0 stub: the contract is fixed; B2 implements it. */
export function calculateCashflow(
  _input: CashflowInput,
  setAsideCents: number | null,
): CashflowResult {
  return {
    status: 'blocked',
    missing: [],
    knownSpendingCents: 0,
    spendingCents: null,
    roomCents: null,
    roomBeforeMissingCents: 0,
    setAsideCents,
    unassignedRoomCents: null,
    setAsideExceedsRoom: null,
    formulaVersion: FORMULA_VERSION,
  };
}
