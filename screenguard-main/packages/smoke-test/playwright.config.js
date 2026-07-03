const { defineConfig } = require("@playwright/test");
const path = require("path");

const reportsDir = path.resolve(__dirname, "reports");

module.exports = defineConfig({
  testDir: path.resolve(__dirname, "tests"),
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  timeout: 30_000,
  reporter: [
    ["list"],
    ["html", { outputFolder: path.join(reportsDir, "html"), open: "never" }],
    ["json", { outputFile: path.join(reportsDir, "results.json") }]
  ],
  outputDir: path.join(reportsDir, "artifacts"),
  use: {
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    trace: "retain-on-failure"
  },
  projects: [
    {
      name: "api",
      grep: /@api/
    },
    {
      name: "webrtc",
      grep: /@webrtc/
    },
    {
      name: "ui",
      grep: /@ui/,
      timeout: 120_000
    }
  ]
});
