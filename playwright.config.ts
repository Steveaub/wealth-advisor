import { defineConfig, devices } from '@playwright/test';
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
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: 'npm run start',
    url: 'http://127.0.0.1:3000',
    // Many journeys share one test server; the deployed demo keeps its default of 20 a minute.
    // Live providers stay off whatever a developer's .env.local says: tests never make paid
    // calls (process variables win over .env files in Next.js).
    env: {
      ADVISOR_RATE_LIMIT_PER_MINUTE: '200',
      OPENAI_INTAKE_ENABLED: 'false',
      OPENAI_API_KEY: '',
      GEMINI_INTAKE_ENABLED: 'false',
      GEMINI_API_KEY: '',
    },
    reuseExistingServer: false,
    timeout: 60000,
  },
});
