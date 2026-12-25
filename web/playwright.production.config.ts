import { defineConfig, devices } from "@playwright/test";

import { TEST_API_ORIGIN } from "./e2e/productionApi";

export default defineConfig({
  testDir: "./e2e",
  testMatch: /production\.spec/,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: {
    baseURL: "http://localhost:4173",
    trace: "retain-on-failure",
  },
  projects: [{ name: "production", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `npm run build && node ../scripts/write-web-config.mjs --api-origin ${TEST_API_ORIGIN} --dist dist && npx vite preview --port 4173 --strictPort`,
    url: "http://localhost:4173",
    reuseExistingServer: false,
    timeout: 180_000,
  },
});
