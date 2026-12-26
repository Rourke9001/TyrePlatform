import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: {
    baseURL: "http://localhost:5173",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "bac-setup",
      use: { ...devices["Desktop Chrome"] },
      testMatch: /bacTasks\.setup\.ts/,
    },
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      dependencies: ["bac-setup"],
      testMatch: ["**/e2e/office/*.spec.ts", "**/e2e/shared/*.spec.ts"],
    },
    {
      name: "android",
      use: { ...devices["Pixel 7"] },
      dependencies: ["bac-setup"],
      testMatch: ["**/e2e/android/*.spec.ts", "**/e2e/phone/*.spec.ts", "**/e2e/shared/*.spec.ts"],
    },
    {
      name: "ios",
      use: { ...devices["iPhone 14"] },
      dependencies: ["bac-setup"],
      testMatch: ["**/e2e/phone/*.spec.ts", "**/e2e/shared/*.spec.ts"],
    },
    {
      name: "auth",
      use: { ...devices["Pixel 7"] },
      testMatch: /auth\.spec/,
    },
  ],
  webServer: {
    command: "npm run dev",
    url: "http://localhost:5173",
    reuseExistingServer: !process.env.CI,
  },
});
