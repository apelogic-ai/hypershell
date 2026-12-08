import { defineConfig, devices } from "@playwright/test";

// Browser journeys run against a running web image; see the web workflow for how CI starts it.
export default defineConfig({
  testDir: "./e2e",
  forbidOnly: true,
  retries: 0,
  // One worker: every journey sets the one shared fixture API's state (POST /__state), so parallel files race.
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: process.env.WEB_E2E_BASE_URL ?? "http://localhost:3000",
    timezoneId: "UTC",
    locale: "en-US",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
});
