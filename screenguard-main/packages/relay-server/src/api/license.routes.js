const express = require("express");
const { License, Customer } = require("../models");
const licenseService = require("../services/license.service");
const asyncHandler = require("../utils/async-handler");

const router = express.Router();

router.get(
  "/",
  asyncHandler(async (_req, res) => {
    const rows = await License.findAll({
      include: [{ model: Customer }],
      order: [["id", "DESC"]]
    });
    res.json(rows);
  })
);

router.post(
  "/",
  asyncHandler(async (req, res) => {
    const license_key = await licenseService.generateLicenseKey();
    const payload = {
      customer_id: req.body.customer_id,
      license_key,
      license_type: req.body.license_type || "monthly",
      start_date: req.body.start_date,
      end_date: req.body.end_date,
      channels: req.body.channels || [],
      max_concurrent: req.body.max_concurrent || 1,
      status: req.body.status || "active"
    };
    const row = await License.create(payload);
    res.status(201).json(row);
  })
);

router.put(
  "/:id",
  asyncHandler(async (req, res) => {
    const row = await License.findByPk(req.params.id);
    if (!row) return res.status(404).json({ message: "License not found" });
    await row.update(req.body || {});
    return res.json(row);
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

router.get(
  "/:id/usage",
  asyncHandler(async (req, res) => {
    const usage = await licenseService.getUsage(req.params.id);
    res.json(usage);
  })
);

module.exports = router;
