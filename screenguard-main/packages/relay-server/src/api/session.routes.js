const express = require("express");
const { Op } = require("sequelize");
const { SessionLog } = require("../models");
const asyncHandler = require("../utils/async-handler");

const router = express.Router();

router.post(
  "/",
  asyncHandler(async (req, res) => {
    const payload = {
      license_id: req.user.licenseId,
      login_time: new Date(),
      ip_address: req.ip,
      device_info: req.body?.device_info || null,
      channels_viewed: req.body?.channels_viewed || []
    };
    const session = await SessionLog.create(payload);
    res.status(201).json(session);
  })
);

router.put(
  "/:id/end",
  asyncHandler(async (req, res) => {
    const session = await SessionLog.findByPk(req.params.id);
    if (!session) return res.status(404).json({ message: "Session not found" });
    const logout = new Date();
    const totalDuration = Math.max(0, Math.floor((logout - new Date(session.login_time)) / 1000));
    await session.update({
      logout_time: logout,
      total_duration: totalDuration
    });
    return res.json(session);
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

router.get(
  "/online",
  asyncHandler(async (_req, res) => {
    if (!_req.admin) return res.status(403).json({ message: "Admin authorization required" });
    const rows = await SessionLog.findAll({
      where: { logout_time: { [Op.is]: null } },
      order: [["login_time", "DESC"]]
    });
    res.json(rows);
  })
);

module.exports = router;
