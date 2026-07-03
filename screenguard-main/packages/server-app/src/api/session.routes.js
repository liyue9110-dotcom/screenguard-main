const express = require("express");
const { Op } = require("sequelize");
const { SessionLog } = require("../models");
const asyncHandler = require("../utils/async-handler");

const router = express.Router();

router.post(
  "/",
  asyncHandler(async (req, res) => {
    if (req.admin) return res.status(403).json({ message: "Admin cannot create session" });

    const row = await SessionLog.create({
      license_id: req.user.licenseId,
      login_time: new Date(),
      ip_address: req.ip,
      device_info: req.body?.device_info || null
    });

    res.status(201).json(row);
  })
);

router.put(
  "/:id/end",
  asyncHandler(async (req, res) => {
    const row = await SessionLog.findByPk(req.params.id);
    if (!row) return res.status(404).json({ message: "Session not found" });

    if (!req.admin && row.license_id !== req.user.licenseId) {
      return res.status(403).json({ message: "No permission" });
    }

    const logoutAt = new Date();
    const totalDuration = Math.max(0, Math.floor((logoutAt - new Date(row.login_time)) / 1000));

    await row.update({ logout_time: logoutAt, total_duration: totalDuration });
    res.json(row);
  })
);

router.get(
  "/current",
  asyncHandler(async (_req, res) => {
    if (!_req.admin) return res.status(403).json({ message: "Admin authorization required" });

    const row = await SessionLog.findOne({
      where: { logout_time: { [Op.is]: null } },
      order: [["login_time", "DESC"]]
    });

    res.json(row || null);
  })
);

router.get(
  "/my-current",
  asyncHandler(async (req, res) => {
    if (req.admin) return res.status(403).json({ message: "Admin cannot query my-current" });

    const row = await SessionLog.findOne({
      where: { license_id: req.user.licenseId, logout_time: { [Op.is]: null } },
      order: [["login_time", "DESC"]]
    });

    res.json(row || null);
  })
);

router.get(
  "/",
  asyncHandler(async (_req, res) => {
    if (!_req.admin) return res.status(403).json({ message: "Admin authorization required" });
    const rows = await SessionLog.findAll({ order: [["login_time", "DESC"]] });
    res.json(rows);
  })
);

module.exports = router;
