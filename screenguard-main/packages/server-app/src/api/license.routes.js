const express = require("express");
const { License, Customer } = require("../models");
const licenseService = require("../services/license.service");
const asyncHandler = require("../utils/async-handler");

const router = express.Router();
const DURATION_DAYS = { monthly: 30, quarterly: 90, yearly: 365 };

function toISODate(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    throw new Error("INVALID_DATE");
  }
  return d.toISOString().slice(0, 10);
}

function addDays(startISO, days) {
  const start = new Date(`${startISO}T00:00:00`);
  const next = new Date(start.getTime() + days * 24 * 60 * 60 * 1000);
  return toISODate(next);
}

function sanitizeAllowedIp(value) {
  if (value === undefined) return undefined;
  const text = String(value || "").trim();
  return text || null;
}

router.get(
  "/",
  asyncHandler(async (_req, res) => {
    const rows = await License.findAll({ include: [{ model: Customer }], order: [["id", "DESC"]] });
    res.json(rows);
  })
);

router.post(
  "/",
  asyncHandler(async (req, res) => {
    const customerId = Number(req.body.customer_id);
    if (!Number.isInteger(customerId) || customerId <= 0) {
      return res.status(400).json({ message: "INVALID_CUSTOMER_ID" });
    }
    const customer = await Customer.findByPk(customerId);
    if (!customer) {
      return res.status(404).json({ message: "CUSTOMER_NOT_FOUND" });
    }

    const licenseType = req.body.license_type || "monthly";
    if (!DURATION_DAYS[licenseType]) {
      return res.status(400).json({ message: "INVALID_LICENSE_TYPE" });
    }

    let startDate;
    let endDate;
    try {
      startDate = req.body.start_date ? toISODate(req.body.start_date) : toISODate(new Date());
      endDate = req.body.end_date ? toISODate(req.body.end_date) : addDays(startDate, DURATION_DAYS[licenseType]);
    } catch (_error) {
      return res.status(400).json({ message: "INVALID_DATE" });
    }

    const row = await License.create({
      customer_id: customerId,
      license_key: await licenseService.generateLicenseKey(),
      license_type: licenseType,
      start_date: startDate,
      end_date: endDate,
      allowed_ip: sanitizeAllowedIp(req.body.allowed_ip),
      status: req.body.status || "active"
    });
    res.status(201).json(row);
  })
);

router.post(
  "/:id/renew",
  asyncHandler(async (req, res) => {
    const row = await licenseService.renewLicense(req.params.id, req.body?.type);
    res.json(row);
  })
);

router.post(
  "/:id/revoke",
  asyncHandler(async (req, res) => {
    const row = await licenseService.revokeLicense(req.params.id);
    res.json(row);
  })
);

router.post(
  "/:id/reset-device",
  asyncHandler(async (req, res) => {
    const row = await licenseService.resetDeviceBinding(req.params.id);
    res.json(row);
  })
);

router.patch(
  "/:id",
  asyncHandler(async (req, res) => {
    const row = await License.findByPk(req.params.id);
    if (!row) return res.status(404).json({ message: "License not found" });

    const payload = {};
    ["license_type", "start_date", "end_date", "status", "device_id", "allowed_ip"].forEach((field) => {
      if (req.body?.[field] !== undefined) payload[field] = req.body[field];
    });
    if (payload.allowed_ip !== undefined) {
      payload.allowed_ip = sanitizeAllowedIp(payload.allowed_ip);
    }
    await row.update(payload);
    res.json(row);
  })
);

module.exports = router;
