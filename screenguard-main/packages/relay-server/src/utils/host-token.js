const crypto = require("crypto");
const config = require("./app-config");

function toBase64Url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function fromBase64Url(input) {
  const padded = input + "=".repeat((4 - (input.length % 4 || 4)) % 4);
  return Buffer.from(padded.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
}

function secondsFromExpiry(expiry = "30m") {
  const match = /^(\d+)([smhd])$/i.exec(expiry);
  if (!match) return 1800;
  const value = Number(match[1]);
  const unit = match[2].toLowerCase();
  if (unit === "s") return value;
  if (unit === "m") return value * 60;
  if (unit === "h") return value * 3600;
  return value * 86400;
}

function generateHostPublishToken(channelId) {
  const now = Math.floor(Date.now() / 1000);
  const ttl = secondsFromExpiry(config.get("host.tokenExpiry"));
  const payload = {
    ts: now,
    exp: now + ttl,
    channelId: String(channelId)
  };

  const payloadEncoded = toBase64Url(JSON.stringify(payload));
  const hmac = crypto
    .createHmac("sha256", config.get("host.secret"))
    .update(payloadEncoded)
    .digest("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");

  return `${payloadEncoded}.${hmac}`;
}

function verifyHostPublishToken(token, expectedChannelId) {
  if (!token || typeof token !== "string" || !token.includes(".")) {
    return { ok: false, reason: "MISSING_TOKEN" };
  }

  const [payloadEncoded, hmac] = token.split(".");
  const expectedHmac = crypto
    .createHmac("sha256", config.get("host.secret"))
    .update(payloadEncoded)
    .digest("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");

  if (hmac !== expectedHmac) {
    return { ok: false, reason: "INVALID_SIGNATURE" };
  }

  let payload;
  try {
    payload = JSON.parse(fromBase64Url(payloadEncoded));
  } catch (error) {
    return { ok: false, reason: "INVALID_PAYLOAD" };
  }

  const now = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp < now) {
    return { ok: false, reason: "TOKEN_EXPIRED" };
  }

  if (String(payload.channelId) !== String(expectedChannelId)) {
    return { ok: false, reason: "CHANNEL_MISMATCH" };
  }

  return { ok: true, payload };
}

module.exports = {
  generateHostPublishToken,
  verifyHostPublishToken
};
