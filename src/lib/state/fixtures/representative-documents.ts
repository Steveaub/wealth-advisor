import { emergencyAccepted, homeConfirmed, retirementAccepted } from '@/test/eval/starts';
import { appStateSchema, MAX_STORED_TURNS, type AppState } from '../contracts';

/**
 * Representative profile documents for the D3 size condition (S3.2b spec §4, T-V9). Fictional
 * data only: built from the guided demo journeys, then grown by repeating their own records
 * with fresh ids. Test-only.
 */

/** (a) The demo journeys' final documents. */
export const demoJourneyDocuments = (): Record<string, AppState> => ({
  emergencyAccepted: emergencyAccepted(),
  retirementAccepted: retirementAccepted(),
  homeConfirmed: homeConfirmed(),
});

const at = (i: number) => new Date(Date.UTC(2026, 10, 2, 12, 0, i % 60, 0)).toISOString();

/** `count` copies of `items`, cycled, each with a fresh id derived from the original. */
function grow<T extends { id: string }>(items: readonly T[], count: number, tag: string): T[] {
  if (items.length === 0) return [];
  return Array.from({ length: count }, (_, i) => {
    const item = items[i % items.length];
    return { ...item, id: `${item.id}_${tag}${i}` };
  });
}

/** A realistic but full text of `length` characters with no identifier-shaped content. */
const prose = (length: number) =>
  'We talked about saving for the house and keeping spending steady each month. '
    .repeat(Math.ceil(length / 78))
    .slice(0, length);

function scaled(
  counts: {
    facts: number;
    goals: number;
    scenarios: number;
    actions: number;
    progress: number;
    goalChanges: number;
    events: number;
  },
  tag: string,
): AppState {
  const base = retirementAccepted();
  const actions = grow(base.actions, counts.actions, tag);
  const action = actions[0];
  const progress = Array.from({ length: counts.progress }, (_, i) => ({
    id: `progress_${tag}${i}`,
    actionId: action.id,
    at: at(i),
    kind: 'contribution' as const,
    amountCents: 150_000 + i,
    provenance: 'user_reported' as const,
    aheadOfPlan: false,
  }));
  const goals = grow(base.goals, counts.goals, tag);
  const goalChanges = Array.from({ length: counts.goalChanges }, (_, i) => ({
    id: `change_${tag}${i}`,
    goalId: goals[0].id,
    at: at(i),
    previousCents: 1_000_000 + i,
    newCents: 1_000_100 + i,
    provenance: 'user_reported' as const,
  }));
  const events = Array.from({ length: counts.events }, (_, i) => ({
    id: `event_${tag}${i}`,
    at: at(i),
    type: 'progress_reported' as const,
    refId: `progress_${tag}${i % Math.max(1, counts.progress)}`,
  }));
  const turns = Array.from({ length: MAX_STORED_TURNS }, (_, i) => ({
    role: i % 2 ? ('advisor' as const) : ('user' as const),
    text: prose(1800),
    mode: 'scripted' as const,
  }));
  return appStateSchema.parse({
    ...base,
    ledger: grow(base.ledger, counts.facts, tag),
    goals,
    scenarios: grow(base.scenarios, counts.scenarios, tag),
    selectedScenarioId: undefined,
    actions,
    progress,
    goalChanges,
    turns,
    events,
  });
}

/** (b) Heavy but realistic: 150 facts, 20 goals, 10 scenarios, 40 actions, 150 progress entries, 12 full turns, 1,000 events. */
export const heavyRealisticDocument = () =>
  scaled(
    {
      facts: 150,
      goals: 20,
      scenarios: 10,
      actions: 40,
      progress: 150,
      goalChanges: 0,
      events: 1000,
    },
    'h',
  );

/** (c) Every array at its schema maximum. */
export const schemaMaximumDocument = () =>
  scaled(
    {
      facts: 500,
      goals: 20,
      scenarios: 10,
      actions: 40,
      progress: 500,
      goalChanges: 500,
      events: 1000,
    },
    'm',
  );

/**
 * A schema-valid document whose schema-parsed compact JSON is exactly `bytes` long: the heavy
 * realistic document with one audit event whose (unbounded) id is padded to the exact length.
 */
export function documentOfSize(bytes: number): AppState {
  const base = heavyRealisticDocument();
  const withId = (id: string) =>
    appStateSchema.parse({
      ...base,
      events: [
        ...base.events.slice(0, -1),
        { id, at: '2026-11-02T12:00:00.000Z', type: 'mode_changed' as const },
      ],
    });
  const size = (d: AppState) => new TextEncoder().encode(JSON.stringify(d)).length;
  const one = size(withId('e'));
  if (bytes < one) throw new Error(`documentOfSize: smallest is ${one} bytes`);
  return withId('e'.repeat(bytes - one + 1));
}
