const express = require("express");
const jwt = require("jsonwebtoken");
const licenseService = require("../services/license.service");
const { requireClientAuth } = require("../middleware/auth.middleware");
const config = require("../utils/app-config");
const asyncHandler = require("../utils/async-handler");
const { getModuleLogger } = require("../utils/logger");
const viewerLockService = require("../services/viewer-lock.service");

const router = express.Router();
const logger = getModuleLogger("auth");

function normalizeIp(ip = "") {
  const value = String(ip || "").trim();
  if (!value) return "";
  if (value.startsWith("::ffff:")) return value.slice("::ffff:".length);
  if (value === "::1") return "127.0.0.1";
  return value;
}

router.post(
  "/login",
  asyncHandler(async (req, res) => {
    const startedAt = Date.now();
    const { licenseKey, deviceId, deviceInfo } = req.body || {};
    const result = await licenseService.loginWithLicense({
      licenseKey,
      deviceId,
      deviceInfo,
      ipAddress: req.ip
    });

    if (!result.ok) {
      logger.warn("License login denied", {
        code: result.code,
        ip: req.ip,
        deviceId,
        licenseKeyPrefix: String(licenseKey || "").slice(0, 7)
      });
      logger.apiCall("POST", "/api/auth/login", 401, Date.now() - startedAt, { code: result.code });
      return res.status(401).json(result);
    }
    logger.userAction("license_login_success", {
      ip: req.ip,
      deviceId,
      licenseId: result.context?.licenseId
    });
    logger.apiCall("POST", "/api/auth/login", 200, Date.now() - startedAt, { code: "OK" });
    return res.json(result);
  })
);

router.post(
  "/verify-device",
  requireClientAuth,
  asyncHandler(async (req, res) => {
    const startedAt = Date.now();
    const result = await licenseService.verifyDeviceBinding(req.user.licenseId, req.body?.deviceId);
    if (!result.ok) {
      logger.warn("Verify device binding failed", {
        code: result.code,
        licenseId: req.user.licenseId
      });
      logger.apiCall("POST", "/api/auth/verify-device", 400, Date.now() - startedAt, { code: result.code });
      return res.status(400).json(result);
    }
    logger.apiCall("POST", "/api/auth/verify-device", 200, Date.now() - startedAt, { code: "OK" });
    return res.json(result);
  })
);

router.post(
  "/refresh",
  requireClientAuth,
  asyncHandler(async (req, res) => {
    const startedAt = Date.now();
    const check = await licenseService.getLicenseForRefresh(req.user.licenseId);
    if (!check.ok) {
      logger.warn("Token refresh denied", {
        code: check.code,
        licenseId: req.user.licenseId
      });
      logger.apiCall("POST", "/api/auth/refresh", 401, Date.now() - startedAt, { code: check.code });
      return res.status(401).json(check);
    }

    const token = jwt.sign(
      {
        role: "client",
        licenseId: req.user.licenseId,
        customerId: req.user.customerId,
        licenseKey: req.user.licenseKey,
        clientIp: req.user.clientIp || normalizeIp(req.ip),
        sessionId: req.user.sessionId,
        deviceId: req.user.deviceId
      },
      config.get("auth.jwtSecret"),
      { expiresIn: config.get("auth.tokenExpiry") }
    );

    // Touch heartbeat on token refresh so the session stays alive even if
    // the client missed its own heartbeat tick.
    if (req.user.sessionId) {
      licenseService.touchSession(req.user.sessionId).catch(() => {});
      viewerLockService.touch({
        sessionId: req.user.sessionId,
        licenseId: req.user.licenseId,
        deviceId: req.user.deviceId
      });
    }

    logger.apiCall("POST", "/api/auth/refresh", 200, Date.now() - startedAt, { code: "OK" });
    res.json({ token });
  })
);

router.post(
  "/heartbeat",
  requireClientAuth,
  asyncHandler(async (req, res) => {
    const startedAt = Date.now();
    const result = await licenseService.touchSession(req.user.sessionId);
    if (!result.ok) {
      logger.apiCall(
        "POST",
        "/api/auth/heartbeat",
        401,
        Date.now() - startedAt,
        { code: result.code }
      );
      return res.status(401).json(result);
    }
    viewerLockService.touch({
      sessionId: req.user.sessionId,
      licenseId: req.user.licenseId,
      deviceId: req.user.deviceId
    });
    logger.apiCall(
      "POST",
      "/api/auth/heartbeat",
      200,
      Date.now() - startedAt,
      { code: "OK" }
    );
    res.json({ ok: true, heartbeat_at: new Date().toISOString() });
  })
);

router.post(
  "/logout",
  requireClientAuth,
  asyncHandler(async (req, res) => {
    const startedAt = Date.now();
    const result = await licenseService.closeSession(req.user.sessionId);
    if (!result.ok) {
      logger.apiCall(
        "POST",
        "/api/auth/logout",
        400,
        Date.now() - startedAt,
        { code: result.code }
      );
      return res.status(400).json(result);
    }
    viewerLockService.release({
      sessionId: req.user.sessionId,
      licenseId: req.user.licenseId,
      deviceId: req.user.deviceId
    }, "auth-logout");
    logger.apiCall(
      "POST",
      "/api/auth/logout",
      200,
      Date.now() - startedAt,
      { code: "OK" }
    );
    res.json({ ok: true });
  })
);

module.exports = router;
