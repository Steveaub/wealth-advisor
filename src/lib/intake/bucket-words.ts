/** Shared destination vocabulary for financial inputs and claims about recorded actions. */
export const BUCKET_WORDS = {
  emergency: /\b(?:emergency|reserve|rainy.day|cushion|safety)\b/i,
  investments: /\b(?:invest\w*|portfolio|brokerage|retirement|401(?:\(k\)|k)?|ira)\b/i,
};
