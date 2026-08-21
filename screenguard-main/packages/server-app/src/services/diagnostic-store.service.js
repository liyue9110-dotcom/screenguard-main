const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const {
  decryptDiagnosticBuffer,
  sha256Hex
} = require("../utils/diagnostic-crypto");

const MAX_ZIP_SIZE = 50 * 1024 * 1024;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const dataRoot = process.env.SG_DATA_DIR || path.resolve(__dirname, "../../data");
const reportRoot = path.join(dataRoot, "diagnostics", "reports");
const ID_PATTERN = /^SGR-\d{8}-[A-F0-9]{8}$/;

function ensureRoot() {
  fs.mkdirSync(reportRoot, { recursive: true });
}

function reportPaths(id) {
  if (!ID_PATTERN.test(String(id || ""))) throw new Error("INVALID_DIAGNOSTIC_REPORT_ID");
  return {
    encrypted: path.join(reportRoot, `${id}.sge`),
    metadata: path.join(reportRoot, `${id}.json`)
  };
}

function cleanupExpiredReports(now = Date.now()) {
  ensureRoot();
  let removed = 0;
  for (const name of fs.readdirSync(reportRoot).filter((item) => item.endsWith(".json"))) {
    const metadataPath = path.join(reportRoot, name);
    try {
      const metadata = JSON.parse(fs.readFileSync(metadataPath, "utf8"));
      if (new Date(metadata.expiresAt).getTime() > now) continue;
      const paths = reportPaths(metadata.id);
      try { fs.unlinkSync(paths.encrypted); } catch (_error) {}
      try { fs.unlinkSync(paths.metadata); } catch (_error) {}
      removed += 1;
    } catch (_error) {
      // A corrupt metadata record is not exposed, but is left for manual inspection.
    }
  }
  return removed;
}

function createReportId(now = new Date()) {
  const day = now.toISOString().slice(0, 10).replaceAll("-", "");
  return `SGR-${day}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

function writeJsonAtomic(filePath, value) {
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  fs.renameSync(temporaryPath, filePath);
}

function saveEncryptedReport({ encryptedBody, ingestKey, metadata = {} }) {
  cleanupExpiredReports();
  ensureRoot();
  const plain = decryptDiagnosticBuffer(encryptedBody, ingestKey);
  if (!plain.length || plain.length > MAX_ZIP_SIZE) throw new Error("DIAGNOSTIC_REPORT_TOO_LARGE");
  if (plain.subarray(0, 4).toString("hex") !== "504b0304") throw new Error("DIAGNOSTIC_ZIP_INVALID");
  const declaredSize = Number(metadata.zipSize || 0);
  if (declaredSize && declaredSize !== plain.length) throw new Error("DIAGNOSTIC_SIZE_MISMATCH");

  const now = new Date();
  const id = createReportId(now);
  const paths = reportPaths(id);
  const record = {
    id,
    uploadedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + RETENTION_MS).toISOString(),
    app: "server",
    appVersion: String(metadata.appVersion || "unknown").slice(0, 40),
    strategy: String(metadata.strategy || "unknown").slice(0, 80),
    sourceHostHash: String(metadata.sourceHostHash || "").replace(/[^a-f0-9]/gi, "").slice(0, 16),
    zipSize: plain.length,
    encryptedSize: encryptedBody.length,
    sha256: sha256Hex(plain)
  };
  fs.writeFileSync(paths.encrypted, encryptedBody, { flag: "wx" });
  try {
    writeJsonAtomic(paths.metadata, record);
  } catch (error) {
    try { fs.unlinkSync(paths.encrypted); } catch (_cleanupError) {}
    throw error;
  }
  return record;
}

function listReports() {
  cleanupExpiredReports();
  ensureRoot();
  return fs.readdirSync(reportRoot)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      try {
        const record = JSON.parse(fs.readFileSync(path.join(reportRoot, name), "utf8"));
        const paths = reportPaths(record.id);
        return fs.existsSync(paths.encrypted) ? record : null;
      } catch (_error) {
        return null;
      }
    })
    .filter(Boolean)
    .sort((left, right) => String(right.uploadedAt).localeCompare(String(left.uploadedAt)));
}

function downloadReport(id, ingestKey) {
  cleanupExpiredReports();
  const paths = reportPaths(id);
  if (!fs.existsSync(paths.encrypted) || !fs.existsSync(paths.metadata)) return null;
  const metadata = JSON.parse(fs.readFileSync(paths.metadata, "utf8"));
  const encrypted = fs.readFileSync(paths.encrypted);
  const plain = decryptDiagnosticBuffer(encrypted, ingestKey);
  if (sha256Hex(plain) !== metadata.sha256) throw new Error("DIAGNOSTIC_REPORT_INTEGRITY_FAILED");
  return { metadata, buffer: plain };
}

function deleteReport(id) {
  const paths = reportPaths(id);
  const existed = fs.existsSync(paths.encrypted) || fs.existsSync(paths.metadata);
  try { fs.unlinkSync(paths.encrypted); } catch (_error) {}
  try { fs.unlinkSync(paths.metadata); } catch (_error) {}
  return { ok: true, deleted: existed, id };
}

const cleanupTimer = setInterval(() => {
  try { cleanupExpiredReports(); } catch (_error) {}
}, 6 * 60 * 60 * 1000);
if (typeof cleanupTimer.unref === "function") cleanupTimer.unref();
try { cleanupExpiredReports(); } catch (_error) {}

module.exports = {
  MAX_ZIP_SIZE,
  RETENTION_MS,
  reportRoot,
  cleanupExpiredReports,
  saveEncryptedReport,
  listReports,
  downloadReport,
  deleteReport
};
