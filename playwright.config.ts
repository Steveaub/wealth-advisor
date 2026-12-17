import { execSync } from 'node:child_process';
import { defineConfig, devices } from '@playwright/test';
import { resolveLocalSupabase } from './tests/support/local-supabase';

/**
 * Browser tests run against a local Supabase stack (`npm run db:start`), never a cloud project.
 * Its URL, publishable key and mail catcher come from the environment (CI) or `supabase status`.
 * The local secret key creates fictional confirmed users in the test setup, and is passed to the
 * LOCAL test server only, for the profile API's database calls (S3.2b-2). It never leaves this
 * machine's local stack.
 */
// Validated here, at config load, so a non-local URL (from the environment or from
// `supabase status`) stops the run before any test service starts.
resolveLocalSupabase(process.env, () => {
  try {
    return execSync('npx supabase status -o env', {
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString();
  } catch {
    throw new Error('Start the local Supabase stack first: npm run db:start');
  }
});
export const SIGNED_IN_STATE = 'tests/.auth/user.json';
// The app reaches local Supabase through a test-only fault injector (tests/support), so browser
// tests can make a sign-out call fail for one fictional user. Everything else passes unchanged.
const FAULT_PROXY_PORT = 54399;
process.env.E2E_FAULT_PROXY_URL = `http://127.0.0.1:${FAULT_PROXY_PORT}`;
export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 2,
  retries: process.env.CI ? 1 : 0,
  use: {
    baseURL: 'http://127.0.0.1:3000',
    trace: 'retain-on-failure',
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
      : {},
  },
  projects: [
    // Signs a fictional confirmed user in once; the journeys reuse that session.
    { name: 'setup', testMatch: /auth\.setup\.ts/, use: { ...devices['Desktop Chrome'] } },
    {
      name: 'desktop',
      use: { ...devices['Desktop Chrome'], storageState: SIGNED_IN_STATE },
      dependencies: ['setup'],
    },
    {
      name: 'mobile',
      use: { ...devices['Pixel 7'], storageState: SIGNED_IN_STATE },
      dependencies: ['setup'],
    },
  ],
  webServer: [
    {
      command: `node tests/support/auth-fault-proxy.mjs ${FAULT_PROXY_PORT} ${process.env.SUPABASE_URL}`,
      // Any answer (Kong replies 401 without a key) means the proxy is forwarding.
      url: `http://127.0.0.1:${FAULT_PROXY_PORT}/auth/v1/health`,
      reuseExistingServer: false,
      timeout: 15000,
    },
    {
      command: 'npm run start',
      url: 'http://127.0.0.1:3000',
      // Many journeys share one test server; the deployed demo keeps its default of 20 a minute.
      // Live providers stay off whatever a developer's .env.local says: tests never make paid
      // calls (process variables win over .env files in Next.js).
      env: {
        ADVISOR_RATE_LIMIT_PER_MINUTE: '200',
        OPENAI_INTAKE_ENABLED: 'false',
        OPENAI_API_KEY: '',
        // Local Supabase only. The secret key is the local stack's, for the profile API.
        SUPABASE_URL: process.env.E2E_FAULT_PROXY_URL,
        SUPABASE_PUBLISHABLE_KEY: process.env.SUPABASE_PUBLISHABLE_KEY ?? '',
        SUPABASE_SECRET_KEY: process.env.E2E_SUPABASE_SECRET_KEY ?? '',
        // The local stack's rollback evidence is recorded (T-O6); hosted stays off until H3.
        PROFILE_ROLLBACK_EVIDENCE: 'on',
        APP_ORIGIN: '',
      },
      reuseExistingServer: false,
      timeout: 60000,
    },
  ],
});
