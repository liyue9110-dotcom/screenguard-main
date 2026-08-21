const crypto = require("crypto");

const MAGIC = Buffer.from("SGDIAG01", "ascii");

function deriveKey(secret, salt) {
  const value = String(secret || "").trim();
  if (value.length < 24) throw new Error("DIAGNOSTIC_UPLOAD_KEY_NOT_CONFIGURED");
  return Buffer.from(crypto.hkdfSync(
    "sha256",
    Buffer.from(value, "utf8"),
    salt,
    Buffer.from("screenguard-diagnostic-v1", "utf8"),
    32
  ));
}

function encryptDiagnosticBuffer(plainBuffer, secret) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = deriveKey(secret, salt);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(MAGIC);
  const ciphertext = Buffer.concat([cipher.update(Buffer.from(plainBuffer || [])), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), ciphertext]);
}

function uploadSignature(secret, timestamp, nonce, body) {
  const bodyHash = crypto.createHash("sha256").update(body).digest("hex");
  return crypto
    .createHmac("sha256", String(secret || ""))
    .update(`${timestamp}\n${nonce}\n${bodyHash}`, "utf8")
    .digest("hex");
}

module.exports = { encryptDiagnosticBuffer, uploadSignature };
