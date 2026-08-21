const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const https = require("https");
const os = require("os");
const {
  encryptDiagnosticBuffer,
  uploadSignature
} = require("../utils/diagnostic-crypto");

const MAX_ZIP_SIZE = 50 * 1024 * 1024;

function postBuffer(endpoint, body, headers) {
  return new Promise((resolve, reject) => {
    const target = new URL(endpoint);
    const transport = target.protocol === "https:" ? https : http;
    const request = transport.request(target, {
      method: "POST",
      headers: { ...headers, "content-length": body.length },
      timeout: 120000
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let data = {};
        try { data = JSON.parse(text); } catch (_error) {}
        if ((response.statusCode || 500) >= 400) {
          reject(new Error(data.message || data.detail || `HTTP_${response.statusCode}`));
          return;
        }
        resolve(data);
      });
    });
    request.on("timeout", () => request.destroy(new Error("DIAGNOSTIC_UPLOAD_TIMEOUT")));
    request.on("error", reject);
    request.end(body);
  });
}

async function uploadDiagnosticReport({ filePath, strategy, appVersion, endpoint, ingestKey }) {
  const stat = fs.statSync(filePath);
  if (!stat.size || stat.size > MAX_ZIP_SIZE) throw new Error("DIAGNOSTIC_REPORT_TOO_LARGE");
  const plain = fs.readFileSync(filePath);
  if (plain.subarray(0, 4).toString("hex") !== "504b0304") throw new Error("DIAGNOSTIC_ZIP_INVALID");
  if (!/^https?:\/\//i.test(String(endpoint || ""))) throw new Error("DIAGNOSTIC_CLOUD_HOST_NOT_CONFIGURED");
  if (String(ingestKey || "").trim().length < 24) throw new Error("DIAGNOSTIC_UPLOAD_KEY_NOT_CONFIGURED");
  const encrypted = encryptDiagnosticBuffer(plain, ingestKey);
  const timestamp = String(Date.now());
  const nonce = crypto.randomBytes(16).toString("hex");
  const signature = uploadSignature(ingestKey, timestamp, nonce, encrypted);
  const hostHash = crypto.createHash("sha256").update(os.hostname(), "utf8").digest("hex").slice(0, 16);
  return postBuffer(endpoint, encrypted, {
    "content-type": "application/octet-stream",
    "x-sg-report-timestamp": timestamp,
    "x-sg-report-nonce": nonce,
    "x-sg-report-signature": signature,
    "x-sg-report-version": String(appVersion || "unknown").slice(0, 40),
    "x-sg-report-strategy": String(strategy || "unknown").slice(0, 80),
    "x-sg-report-zip-size": String(stat.size),
    "x-sg-report-host": hostHash
  });
}

module.exports = { uploadDiagnosticReport };
