export {
  FORMULA_VERSION,
  MODEL_LIMITATIONS,
  financialProfileSchema,
  freedomInputSchema,
  emergencyInputSchema,
  type FinancialProfile,
} from './contracts';
export { calculateFreedom, projectSpending } from './freedom';
export { calculateEmergency } from './emergency';
export { cashflowWarnings, compareReserveScenarios } from './scenarios';
export { calculateDashboard } from './dashboard';
export { DEMO_PROFILES } from './profiles';
export {
  ASSUMPTIONS_VERSION,
  DEFAULT_ASSUMPTIONS,
  assumptionSetSchema,
  percent,
  type AssumptionSet,
} from './assumptions';
