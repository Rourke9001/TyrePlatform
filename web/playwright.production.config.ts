import { defineConfig, devices } from "@playwright/test";

import { TEST_API_ORIGIN } from "./e2e/productionApi";

export default defineConfig({
  testDir: "./e2e",
  testMatch: /production\.spec/,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: {
    baseURL: `http://localhost:${process.env.PRODUCTION_WEB_PORT ?? 0}`,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] }, grep: /@every-engine/ },
  ],
  webServer: {
    command: `npm run build && node ../scripts/write-web-config.mjs --api-origin ${TEST_API_ORIGIN} --dist dist && npx vite preview --port 0`,
    env: { NO_COLOR: "1" },
    wait: { stdout: /Local:\s+http:\/\/localhost:(?<production_web_port>\d+)/ },
    timeout: 180_000,
  },
});
