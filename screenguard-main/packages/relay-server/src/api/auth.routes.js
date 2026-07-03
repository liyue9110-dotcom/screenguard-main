const express = require("express");
const jwt = require("jsonwebtoken");
const licenseService = require("../services/license.service");
const { requireClientAuth } = require("../middleware/auth.middleware");
const config = require("../utils/app-config");
const asyncHandler = require("../utils/async-handler");

const router = express.Router();

router.post(
  "/login",
  asyncHandler(async (req, res) => {
    const { licenseKey, deviceId, deviceInfo } = req.body || {};
    const ipAddress = req.ip;
    const result = await licenseService.loginWithLicense({
      licenseKey,
      deviceId,
      ipAddress,
      deviceInfo
    });

    if (!result.ok) {
      return res.status(401).json(result);
    }

    return res.json(result);
  })
);

router.post(
  "/verify-device",
  requireClientAuth,
  asyncHandler(async (req, res) => {
    const { deviceId } = req.body || {};
    const licenseId = req.user.licenseId;
    const result = await licenseService.verifyDeviceBinding(licenseId, deviceId);
    if (!result.ok) return res.status(400).json(result);
    return res.json(result);
  })
);

router.post(
  "/refresh",
  requireClientAuth,
  asyncHandler(async (req, res) => {
    const token = jwt.sign(
      {
        licenseId: req.user.licenseId,
        customerId: req.user.customerId,
        licenseKey: req.user.licenseKey,
        channels: req.user.channels,
        role: "client"
      },
      config.get("auth.jwtSecret"),
      { expiresIn: config.get("auth.tokenExpiry") }
    );
    return res.json({ token });
  })
);

module.exports = router;
