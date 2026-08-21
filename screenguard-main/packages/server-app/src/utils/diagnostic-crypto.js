const crypto = require("crypto");

const MAGIC = Buffer.from("SGDIAG01", "ascii");
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + SALT_BYTES + IV_BYTES + TAG_BYTES;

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
  const plain = Buffer.from(plainBuffer || []);
  const salt = crypto.randomBytes(SALT_BYTES);
  const iv = crypto.randomBytes(IV_BYTES);
  const key = deriveKey(secret, salt);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(MAGIC);
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([MAGIC, salt, iv, tag, ciphertext]);
}

function decryptDiagnosticBuffer(encryptedBuffer, secret) {
  const encrypted = Buffer.from(encryptedBuffer || []);
  if (encrypted.length <= HEADER_BYTES || !encrypted.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error("DIAGNOSTIC_ENVELOPE_INVALID");
  }
  let offset = MAGIC.length;
  const salt = encrypted.subarray(offset, offset += SALT_BYTES);
  const iv = encrypted.subarray(offset, offset += IV_BYTES);
  const tag = encrypted.subarray(offset, offset += TAG_BYTES);
  const ciphertext = encrypted.subarray(offset);
  const key = deriveKey(secret, salt);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(MAGIC);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function sha256Hex(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function uploadSignature(secret, timestamp, nonce, body) {
  const bodyHash = sha256Hex(body);
  return crypto
    .createHmac("sha256", String(secret || ""))
    .update(`${timestamp}\n${nonce}\n${bodyHash}`, "utf8")
    .digest("hex");
}

function safeEqualHex(left, right) {
  const a = Buffer.from(String(left || ""), "hex");
  const b = Buffer.from(String(right || ""), "hex");
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = {
  MAGIC,
  HEADER_BYTES,
  encryptDiagnosticBuffer,
  decryptDiagnosticBuffer,
  sha256Hex,
  uploadSignature,
  safeEqualHex
};
