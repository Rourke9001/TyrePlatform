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
    // capture.spec.ts writes the rows whose totals dashboard.spec.ts asserts, so
    // android waits for this project.
    {
      name: "bac-readonly",
      use: { ...devices["Desktop Chrome"] },
      testMatch: /dashboard\.spec/,
      dependencies: ["bac-setup"],
    },
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      dependencies: ["bac-setup"],
      testIgnore: /capture\.spec|captureLink\.spec|dashboard\.spec|auth\.spec|production\.spec/,
    },
    {
      name: "android",
      use: { ...devices["Pixel 7"] },
      dependencies: ["bac-readonly"],
      testIgnore:
        /admin\.spec|tyres\.spec|fitments\.spec|rotation\.spec|dashboard\.spec|auth\.spec|production\.spec/,
    },
    {
      name: "ios",
      use: { ...devices["iPhone 14"] },
      dependencies: ["bac-setup"],
      testIgnore:
        /capture\.spec|admin\.spec|tyres\.spec|fitments\.spec|rotation\.spec|dashboard\.spec|auth\.spec|production\.spec/,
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
