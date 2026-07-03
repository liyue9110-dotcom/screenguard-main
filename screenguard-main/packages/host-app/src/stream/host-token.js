const crypto = require("crypto");
const path = require("path");
const fs = require("fs");

function toBase64Url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function loadRootConfig() {
  const rootConfigPath = path.resolve(__dirname, "../../../../config/default.json");
  return JSON.parse(fs.readFileSync(rootConfigPath, "utf8"));
}

function parseExpiry(expiry = "30m") {
  const m = /^(\d+)([smhd])$/i.exec(expiry);
  if (!m) return 1800;
  const value = Number(m[1]);
  const unit = m[2].toLowerCase();
  if (unit === "s") return value;
  if (unit === "m") return value * 60;
  if (unit === "h") return value * 3600;
  return value * 86400;
}

function generateHostToken(channelId) {
  const cfg = loadRootConfig();
  const now = Math.floor(Date.now() / 1000);
  const exp = now + parseExpiry(cfg.host.tokenExpiry || "30m");
  const payload = {
    ts: now,
    exp,
    channelId: String(channelId)
  };
  const payloadEncoded = toBase64Url(JSON.stringify(payload));
  const hmac = crypto
    .createHmac("sha256", cfg.host.secret)
    .update(payloadEncoded)
    .digest("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");

  return `${payloadEncoded}.${hmac}`;
}

module.exports = {
  generateHostToken
};
