const express = require("express");
const config = require("../utils/app-config");
const { requireAdminAuth } = require("../middleware/auth.middleware");
const store = require("../services/diagnostic-store.service");
const {
  uploadSignature,
  safeEqualHex
} = require("../utils/diagnostic-crypto");

const router = express.Router();
const recentNonces = new Map();
const rateBuckets = new Map();
const MAX_ENCRYPTED_SIZE = store.MAX_ZIP_SIZE + 1024;
const AUTH_WINDOW_MS = 5 * 60 * 1000;

function ingestKey() {
  return String(config.has("cloud.ingestKey") ? config.get("cloud.ingestKey") : "").trim();
}

function clientAddress(req) {
  return String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || req.ip || "unknown")
    .split(",")[0]
    .trim();
}

function allowRate(ip) {
  const now = Date.now();
  const current = rateBuckets.get(ip);
  if (!current || now - current.startedAt >= 60 * 60 * 1000) {
    rateBuckets.set(ip, { startedAt: now, count: 1 });
    return true;
  }
  current.count += 1;
  return current.count <= 12;
}

function verifyUpload(req) {
  const key = ingestKey();
  if (key.length < 24 || key === "set-by-environment") throw new Error("DIAGNOSTIC_UPLOAD_DISABLED");
  const timestamp = String(req.headers["x-sg-report-timestamp"] || "");
  const nonce = String(req.headers["x-sg-report-nonce"] || "");
  const signature = String(req.headers["x-sg-report-signature"] || "");
  const time = Number(timestamp);
  const now = Date.now();
  if (!Number.isFinite(time) || Math.abs(now - time) > AUTH_WINDOW_MS) throw new Error("DIAGNOSTIC_AUTH_EXPIRED");
  if (!/^[a-f0-9]{32}$/i.test(nonce)) throw new Error("DIAGNOSTIC_NONCE_INVALID");
  for (const [item, seenAt] of recentNonces.entries()) {
    if (now - seenAt > AUTH_WINDOW_MS) recentNonces.delete(item);
  }
  if (recentNonces.has(nonce)) throw new Error("DIAGNOSTIC_REPLAY_REJECTED");
  const expected = uploadSignature(key, timestamp, nonce, req.body);
  if (!safeEqualHex(signature, expected)) throw new Error("DIAGNOSTIC_AUTH_FAILED");
  recentNonces.set(nonce, now);
  return key;
}

router.post(
  "/upload",
  express.raw({ type: "application/octet-stream", limit: MAX_ENCRYPTED_SIZE }),
  (req, res) => {
    try {
      if (!Buffer.isBuffer(req.body) || !req.body.length) {
        res.status(400).json({ message: "DIAGNOSTIC_BODY_REQUIRED" });
        return;
      }
      if (!allowRate(clientAddress(req))) {
        res.status(429).json({ message: "DIAGNOSTIC_UPLOAD_RATE_LIMIT" });
        return;
      }
      const key = verifyUpload(req);
      const report = store.saveEncryptedReport({
        encryptedBody: req.body,
        ingestKey: key,
        metadata: {
          appVersion: req.headers["x-sg-report-version"],
          strategy: req.headers["x-sg-report-strategy"],
          zipSize: req.headers["x-sg-report-zip-size"],
          sourceHostHash: req.headers["x-sg-report-host"]
        }
      });
      res.status(201).json({
        ok: true,
        reportId: report.id,
        uploadedAt: report.uploadedAt,
        expiresAt: report.expiresAt
      });
    } catch (error) {
      const authFailure = /AUTH|NONCE|REPLAY|DISABLED/.test(String(error.message));
      res.status(authFailure ? 401 : 400).json({ message: error.message || "DIAGNOSTIC_UPLOAD_FAILED" });
    }
  }
);

router.get("/admin", requireAdminAuth, (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ retentionDays: 7, reports: store.listReports() });
});

router.get("/admin/:id/download", requireAdminAuth, (req, res, next) => {
  try {
    const report = store.downloadReport(req.params.id, ingestKey());
    if (!report) {
      res.status(404).json({ message: "DIAGNOSTIC_REPORT_NOT_FOUND" });
      return;
    }
    res.set("Cache-Control", "no-store");
    res.set("Content-Type", "application/zip");
    res.set("Content-Disposition", `attachment; filename="ScreenGuard-${report.metadata.id}.zip"`);
    res.set("Content-Length", String(report.buffer.length));
    res.send(report.buffer);
  } catch (error) {
    next(error);
  }
});

router.delete("/admin/:id", requireAdminAuth, (req, res, next) => {
  try {
    res.json(store.deleteReport(req.params.id));
  } catch (error) {
    next(error);
  }
});

module.exports = router;
