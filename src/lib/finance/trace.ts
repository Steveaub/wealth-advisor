/**
 * Every engine output carries a trace, so any figure on screen can explain its inputs,
 * assumptions, method and versions ("How this was calculated"). Built from data, never model text.
 */
export type Provenance = 'stated' | 'user_reported_change' | 'provider_verified';
export type TraceBasis = 'confirmed' | 'preliminary' | 'simulated';

export interface Trace {
  formulaVersion: string;
  assumptionsVersion: string;
  rulesVersion?: string;
  factIds: string[];
  goalIds: string[];
  assumptionsUsed: string[];
  basis: TraceBasis;
  /** Inputs whose absence made the result preliminary or blocked. */
  missing: string[];
  provenance: Provenance[];
  /** One plain sentence, e.g. "Emergency cash ÷ monthly emergency budget". */
  method: string;
}
