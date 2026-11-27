import type { IntakeRequest } from './contracts';

/**
 * Whether a reported debt payment is already inside the other bills (docs/FINANCIAL_RULES.md,
 * section B). "Included" leaves the payment out of the hard-month budget, so it is accepted only
 * from a plain statement that links that payment to those bills, whoever proposed it. Anything
 * else is no answer, and the person is asked:
 *
 * - The statement must name the payment: "the student loan payment", "that payment", or a
 *   payment amount already said ("that $350"). Another expense included in the bills
 *   ("our $150 internet bill is included in the $500") says nothing about it.
 * - Negation is read in place: "our bills do not include the loan payment" and "that payment
 *   doesn't count as part of our bills" are separate, never included.
 * - A question, an uncertain sentence ("I think", "not sure", "whether") or two statements that
 *   disagree in one message establish nothing.
 * - "Plus $500 for the car payment" is on top of necessities; it does not say where the payment
 *   sits in the other bills.
 *
 * Live test 2026-11-19; Codex review of PR #61 (6dd4cb0).
 */
export type Treatment = 'included' | 'separate';

const APOSTROPHE = /[‘’]/g;
const QUESTION = /\?\s*$/;
const UNCERTAIN =
  /\b(?:maybe|might|probably|possibly|perhaps|i think|i guess|i believe|not sure|unsure|don't know|do not know|no idea|whether|wonder)\b/i;

const MESSAGE_PAYMENT =
  /\b(?:paying|pay|payments?(?:\s+(?:is|of))?)\s+(?:about\s+)?\$(\d[\d,]*(?:\.\d{1,2})?)/gi;

function amountPattern(cents: number): string {
  const dollars = Math.floor(cents / 100);
  const digits = String(dollars).replace(/\B(?=(\d{3})+(?!\d))/g, ',?');
  const decimals = cents % 100 ? `\\.${String(cents % 100).padStart(2, '0')}` : '(?:\\.00)?';
  return `\\$${digits}${decimals}(?![\\d,])`;
}

/** Words that make "we pay $350" a debt payment, not a bill like internet or rent. */
const DEBT_CONTEXT =
  /\b(?:loan|debt|card|car|auto|mortgage|toward(?:s)? (?:it|that|the balance))\b/i;

/**
 * Debt payment amounts the person has given: earlier payment notes, and "paying $350" in a
 * sentence of this message that is about a debt ("on a student loan", "toward it" after the card).
 */
function paymentAmounts(input: Pick<IntakeRequest, 'message' | 'state'>): number[] {
  const amounts = input.state.facts
    .filter(
      (f) =>
        f.field === 'monthlyDebtPaymentCents' &&
        typeof f.value === 'number' &&
        !['discarded', 'superseded'].includes(f.status),
    )
    .map((f) => f.value as number);
  for (const sentence of input.message.split(/(?<=[.!?])\s+/))
    if (DEBT_CONTEXT.test(sentence))
      for (const m of sentence.matchAll(MESSAGE_PAYMENT))
        amounts.push(Math.round(Number(m[1].replace(/,/g, '')) * 100));
  return [...new Set(amounts)];
}

const DEBT_WORD = String.raw`(?:car|auto|student|loan|debt|card|credit card|mortgage|personal)`;
/**
 * "The student loan payment", "that $300 payment", "our card payment": a payment named as a debt
 * payment. The word right before "payment" must be a determiner or a debt word, so "our internet
 * payment" is another bill.
 */
const NAMED_PAYMENT = String.raw`(?:(?:that|this|the|our|my|its)\s+(?:\$\d[\d,]*(?:\.\d{2})?\s+)?(?:(?:monthly|minimum)\s+)?(?:${DEBT_WORD}\s+)*|(?:(?:monthly|minimum)\s+)?(?:${DEBT_WORD}\s+)+)payments?`;
const BILLS = String.raw`(?:(?:our|my|the|those|these|other|monthly|must-pay|required|fixed|household)\s+)*(?:bills|commitments)|(?:the|that|those)\s+\$\d[\d,]*(?:\.\d{2})?(?:\s+(?:of|in)\s+(?:(?:our|my|other|monthly)\s+)*(?:bills|commitments))?|them|that (?:amount|total)`;
/** "is", "was", "are" or a contracted "'s" right after the payment ("it's separate"). */
const IS = String.raw`(?:'s|\s+(?:is|was|are))`;
const IS_NOT = String.raw`(?:\s+(?:is not|isn't|is never|was not|wasn't|are not|aren't))`;
const ALREADY = String.raw`(?:(?:already|also|all)\s+)?`;

const PLACE = String.raw`(?:(?:included|counted)\s+(?:in|within|as part of|among)|part of|in|inside|within)`;

/**
 * `payment` names the payment as a subject; `paid`, when given, is the payment clause a
 * "which" refers back to ("we pay $350 a month, which is already part of the $600 in bills").
 */
function patterns(payment: string, paid?: string): Record<Treatment, RegExp[]> {
  const P = `(?:${payment})`;
  const B = `(?:${BILLS})`;
  const re = (s: string) => new RegExp(String.raw`\b${s}`, 'i');
  const W = paid
    ? String.raw`(?:${paid})(?:\s+(?:a|per|each)\s+month)?(?:\s+(?:on|toward|towards|for)\s+[^,.!?;]{1,40})?,?\s+which`
    : null;
  return {
    included: [
      ...(W ? [re(String.raw`${W}${IS}\s+${ALREADY}${PLACE}\s+${B}`)] : []),
      re(
        String.raw`${P}${IS}\s+${ALREADY}(?:included|counted)\s+(?:in|within|as part of|among)\s+${B}`,
      ),
      re(String.raw`${P}${IS}\s+${ALREADY}(?:part of|in|inside|within)\s+${B}`),
      re(String.raw`${B}\s+${ALREADY}(?:include|includes|cover|covers|contain|contains)\s+${P}`),
    ],
    separate: [
      ...(W
        ? [
            re(String.raw`${W}${IS_NOT}\s+${ALREADY}${PLACE}\s+${B}`),
            re(
              String.raw`${W}${IS}\s+(?:also\s+)?(?:separate from|on top of|outside(?: of)?|in addition to|excluded from)\s+${B}`,
            ),
          ]
        : []),
      re(
        String.raw`${P}${IS_NOT}\s+${ALREADY}(?:included|counted)\s+(?:in|within|as part of|among)\s+${B}`,
      ),
      re(String.raw`${P}${IS_NOT}\s+(?:part of|in|inside|within)\s+${B}`),
      re(
        String.raw`${P}\s+(?:does not|doesn't|do not|don't)\s+count\s+(?:as part of|toward|towards|in|among)\s+${B}`,
      ),
      re(
        String.raw`${B}\s+(?:do not|don't|does not|doesn't|never)\s+(?:include|cover|contain)\s+${P}`,
      ),
      re(
        String.raw`${P}${IS}\s+(?:also\s+)?(?:separate from|on top of|outside(?: of)?|in addition to|excluded from)\s+${B}`,
      ),
    ],
  };
}

/**
 * A second predicate joined to the same payment subject: "the $300 car payment is included in
 * our other bills and is also on top of those bills". Only a conjunction followed directly by a
 * verb or the predicate counts, so "…, and utilities are on top of those bills" keeps its own
 * subject (Codex recheck of fe01ee8).
 */
const AND = String.raw`(?:,\s*)?\b(?:and|but|yet)\s+`;
const BE = String.raw`(?:(?:is|was|are)\s+)?`;
const COORDINATED: Record<Treatment, RegExp[]> = (() => {
  const B = `(?:${BILLS})`;
  const re = (s: string) => new RegExp(s, 'i');
  return {
    included: [re(String.raw`${AND}${BE}${ALREADY}${PLACE}\s+${B}`)],
    separate: [
      re(
        String.raw`${AND}(?:is not|isn't|was not|wasn't|are not|aren't|not)\s+${ALREADY}${PLACE}\s+${B}`,
      ),
      re(
        String.raw`${AND}${BE}(?:also\s+)?(?:separate from|on top of|outside(?: of)?|in addition to|excluded from)\s+${B}`,
      ),
      re(
        String.raw`${AND}(?:does not|doesn't)\s+count\s+(?:as part of|toward|towards|in|among)\s+${B}`,
      ),
    ],
  };
})();

function stated(
  sentences: string[],
  payment: string,
  paid?: string,
): { found: Set<Treatment>; unsure: boolean } {
  const rules = patterns(payment, paid);
  const found = new Set<Treatment>();
  let unsure = false;
  for (const s of sentences) {
    const here = (['included', 'separate'] as const).filter((t) => rules[t].some((r) => r.test(s)));
    if (!here.length) continue;
    // The same subject given both treatments in one sentence: the statement is contradictory.
    const both = here.some((t) =>
      COORDINATED[t === 'included' ? 'separate' : 'included'].some((r) => r.test(s)),
    );
    if (QUESTION.test(s) || UNCERTAIN.test(s) || both) unsure = true;
    else here.forEach((t) => found.add(t));
  }
  return { found, unsure };
}

/** The one treatment the person plainly stated in this message, or null to ask. */
export function statedTreatment(input: Pick<IntakeRequest, 'message' | 'state'>): Treatment | null {
  const message = input.message.replace(APOSTROPHE, "'");
  const sentences = message.split(/(?<=[.!?])\s+/);
  const amounts = paymentAmounts(input).map(amountPattern);
  // Named: a payment word, or an amount the person gave as a payment.
  const named = [
    NAMED_PAYMENT,
    ...(amounts.length
      ? [String.raw`(?:that|this|the)\s+(?:${amounts.join('|')})(?!\s+of\b)`]
      : []),
  ].join('|');
  // "We pay $350 a month, which…": the payment clause itself, or a named payment.
  const paid = [
    ...(amounts.length ? [String.raw`(?:pay|paying)\s+(?:about\s+)?(?:${amounts.join('|')})`] : []),
    NAMED_PAYMENT,
  ].join('|');
  const strict = stated(sentences, named, paid);
  // "It" may be the payment or anything else: never enough to accept, but a disagreeing "it's
  // separate from them" after "that payment is included" still makes the message unclear.
  const loose = stated(sentences, String.raw`it|that|this`);
  const all = new Set([...strict.found, ...loose.found]);
  if (strict.unsure || loose.unsure || all.size !== 1 || strict.found.size !== 1) return null;
  return [...strict.found][0];
}
