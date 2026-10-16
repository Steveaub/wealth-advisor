import type { Connection, ImportBatch } from './contracts';
/** Fictional sandbox-shaped records; these are NOT evidence of provider connectivity. */
export function createDemoImport(now = new Date()): {
  userId: string;
  connections: Connection[];
  batch: ImportBatch;
} {
  const userId = 'fictional-demo';
  const asOf = now.toISOString();
  return {
    userId,
    connections: [
      {
        id: 'demo-bank',
        userId,
        provider: 'plaid',
        status: 'active',
        consent: ['accounts:read', 'transactions:read'],
        consentedAt: asOf,
      },
      {
        id: 'demo-broker',
        userId,
        provider: 'snaptrade',
        status: 'active',
        consent: ['accounts:read', 'holdings:read'],
        consentedAt: asOf,
      },
    ],
    batch: {
      accounts: [
        {
          id: 'demo-cash',
          connectionId: 'demo-bank',
          userId,
          provider: 'plaid',
          sourceId: 'cash-1',
          name: 'Fictional emergency savings',
          currency: 'USD',
          balanceCents: 3000000,
          asOf,
          classification: 'emergency',
          reviewed: true,
          restricted: false,
        },
        {
          id: 'demo-investments',
          connectionId: 'demo-broker',
          userId,
          provider: 'snaptrade',
          sourceId: 'invest-1',
          name: 'Fictional brokerage',
          currency: 'USD',
          balanceCents: 41666667,
          asOf,
          classification: 'investment',
          reviewed: true,
          restricted: false,
        },
      ],
      holdings: [
        {
          id: 'demo-holding',
          accountId: 'demo-investments',
          userId,
          sourceId: 'position-1',
          symbol: 'FICTIONAL',
          quantity: null,
          valueCents: 41666667,
          currency: 'USD',
          asOf,
        },
      ],
      transactions: [],
      warnings: ['Fictional fixture data. No bank or brokerage is connected.'],
    },
  };
}
