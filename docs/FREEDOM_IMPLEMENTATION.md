# Freedom model implementation

Related: Issue #2. Implements the recurring annual lifestyle model in `FINANCIAL_RULES.md` without UI, emergency calculation, account connections, or financial execution.

`calculateFreedom` accepts positive annual spending, nonnegative eligible investments (USD integer cents), and a withdrawal-rate assumption. Annual funding is portfolio × rate; funded months are annual funding ÷ (annual spending ÷ 12). Target portfolio is annual spending ÷ rate. Funding gap floors at zero. Return values include both uncapped months and capped 0–12 progress. Monetary display outputs round to cents; ratios remain unrounded. Inputs and overflow are validated.

`projectSpending` compounds independent annual inflation and lifestyle-growth assumptions for the chosen horizon. It is a sensitivity model, not a forecast. Versioned limitations cover taxes, withdrawal horizon, inflation, market/sequence risk and account access. The illustrative 4% rate guarantees neither principal preservation nor indefinite portfolio survival. Emergency and restricted assets must be excluded from eligible investments.

Shared runtime profile schemas and three explicitly fictional personas establish typed input contracts for subsequent emergency/scenario and UI slices. They are not customer data or evidence of provider connectivity. AI cannot perform or overwrite arithmetic; these functions are deterministic and contain no network or money movement calls.

Validation: `npm run check` runs lint, TypeScript, unit tests and a production build. `npm test -- src/lib/finance/freedom.test.ts` runs the scoped golden, projection and invalid-input cases. The foundation's browser checks validate startup only; the financial UI is a separate review slice.
