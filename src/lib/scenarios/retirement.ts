import type { Scenario } from './contracts';

/** The person's own confirmed planned monthly savings, invested. */
export const INVEST_PLANNED = 'invest-planned';
/** Everything available to save each month, invested. */
export const INVEST_ALL = 'invest-all';
const CUSTOM = 'invest-custom-';

export const isInvestScenario = (id: string) =>
  id === INVEST_PLANNED || id === INVEST_ALL || id.startsWith(CUSTOM);

const dollars = (cents: number) =>
  `$${(cents / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

/**
 * A monthly investment amount, stored with the plan like any scenario. It is never run through
 * a month-by-month simulation: without return assumptions there is no honest end date, so the
 * retirement comparison reads only today's Freedom figures for it.
 */
export function investScenario(id: string, monthlyCents: number): Scenario {
  return {
    id,
    label:
      id === INVEST_PLANNED
        ? `Your planned ${dollars(monthlyCents)} a month`
        : id === INVEST_ALL
          ? `All ${dollars(monthlyCents)} available to save`
          : `${dollars(monthlyCents)} a month`,
    levers: {
      monthlySetAsideCents: monthlyCents,
      spendingChanges: [],
      goalTargetOverrides: {},
      order: ['investments'],
    },
    createdBy: id.startsWith(CUSTOM) ? 'user' : 'rule',
  };
}

export const customInvestScenario = (monthlyCents: number) =>
  investScenario(`${CUSTOM}${monthlyCents}`, monthlyCents);
