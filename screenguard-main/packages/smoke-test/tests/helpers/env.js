const fs = require("fs");
const path = require("path");

const fixturePath = path.resolve(__dirname, "../../fixtures/test-data.json");
const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));

const env = {
  apiBase: process.env.SG_API_BASE || fixture.apiBase,
  adminKey: process.env.SG_ADMIN_KEY || fixture.adminKey,
  validLicenseKey: process.env.SG_E2E_LICENSE_KEY || fixture.defaultValidLicenseKey,
  invalidLicenseKey: process.env.SG_INVALID_LICENSE_KEY || fixture.defaultInvalidLicenseKey,
  deviceId: process.env.SG_TEST_DEVICE_ID || fixture.defaultDeviceId,
  clientAppMain:
    process.env.SG_CLIENT_MAIN ||
    path.resolve(__dirname, "../../../client-app/main.js"),
  requireLicense: process.env.SG_REQUIRE_VALID_LICENSE === "1"
};

function shouldSkipLicenseFlow() {
  return !process.env.SG_E2E_LICENSE_KEY && !env.requireLicense;
}

module.exports = {
  env,
  shouldSkipLicenseFlow
};
