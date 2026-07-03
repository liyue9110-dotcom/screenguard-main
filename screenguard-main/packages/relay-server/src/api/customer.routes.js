const express = require("express");
const { Customer, License } = require("../models");
const asyncHandler = require("../utils/async-handler");

const router = express.Router();

router.get(
  "/",
  asyncHandler(async (_req, res) => {
    const rows = await Customer.findAll({
      include: [{ model: License }],
      order: [["id", "DESC"]]
    });
    res.json(rows);
  })
);

router.post(
  "/",
  asyncHandler(async (req, res) => {
    const { name, contact, company, notes } = req.body || {};
    const created = await Customer.create({ name, contact, company, notes });
    res.status(201).json(created);
  })
);

router.put(
  "/:id",
  asyncHandler(async (req, res) => {
    const row = await Customer.findByPk(req.params.id);
    if (!row) return res.status(404).json({ message: "Customer not found" });
    await row.update(req.body || {});
    return res.json(row);
  })
);

router.patch(
  "/:id/status",
  asyncHandler(async (req, res) => {
    const row = await Customer.findByPk(req.params.id);
    if (!row) return res.status(404).json({ message: "Customer not found" });
    await row.update({ status: req.body?.status || "active" });
    return res.json(row);
  })
);

module.exports = router;
