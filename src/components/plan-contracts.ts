import type { FinancialProfile } from '@/lib/finance';
export type Action = {
  scenario: string;
  title: string;
  status: 'selected' | 'completed';
  profileId: string;
  profileSource: FinancialProfile['source'];
};
export const scenarioTitles: Record<string, string> = {
  'reserve-first': 'Build your buffer',
  split: 'Balance both goals',
  'invest-first': 'Prioritize investing',
};
