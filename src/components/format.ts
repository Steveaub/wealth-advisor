export const money = (cents: number) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 0,
  }).format(cents / 100);
export const months = (value: number | null) =>
  value === null ? 'Not currently refillable' : `${value} ${value === 1 ? 'month' : 'months'}`;
