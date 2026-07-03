const express = require("express");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const { SecurityAlert, CameraSnapshot, SessionLog } = require("../models");
const asyncHandler = require("../utils/async-handler");

const uploadRoot = path.resolve(__dirname, "../../uploads");
const snapshotRoot = path.join(uploadRoot, "snapshots");
const faceRoot = path.join(uploadRoot, "face");
fs.mkdirSync(snapshotRoot, { recursive: true });
fs.mkdirSync(faceRoot, { recursive: true });

const storage = multer.diskStorage({
  destination(req, _file, cb) {
    const type = req.path.includes("face") ? faceRoot : snapshotRoot;
    cb(null, type);
  },
  filename(req, file, cb) {
    const ext = path.extname(file.originalname || ".jpg") || ".jpg";
    cb(null, `${Date.now()}_${Math.random().toString(16).slice(2)}${ext}`);
  }
});

const upload = multer({ storage });
const router = express.Router();

router.post(
  "/alerts",
  asyncHandler(async (req, res) => {
    const payload = {
      ...req.body,
      license_id: req.user.licenseId,
      alert_time: new Date()
    };
    const row = await SecurityAlert.create(payload);
    res.status(201).json(row);
  })
);

router.get(
  "/alerts",
  asyncHandler(async (_req, res) => {
    if (!_req.admin) return res.status(403).json({ message: "Admin authorization required" });
    const rows = await SecurityAlert.findAll({ order: [["alert_time", "DESC"]] });
    res.json(rows);
  })
);

router.patch(
  "/alerts/:id",
  asyncHandler(async (req, res) => {
    if (!req.admin) return res.status(403).json({ message: "Admin authorization required" });
    const row = await SecurityAlert.findByPk(req.params.id);
    if (!row) return res.status(404).json({ message: "Alert not found" });
    await row.update({
      handled: req.body?.handled ?? true,
      handled_at: new Date(),
      handled_note: req.body?.handled_note || null
    });
    return res.json(row);
  })
);

router.post(
  "/camera-snapshot",
  upload.single("file"),
  asyncHandler(async (req, res) => {
    const sessionId = req.body?.session_id;
    const snapshotUrl = req.file ? req.file.path : req.body?.snapshot_url;
    const row = await CameraSnapshot.create({
      session_id: sessionId,
      snapshot_url: snapshotUrl
    });
    res.status(201).json(row);
  })
);

router.post(
  "/face-snapshot",
  upload.single("file"),
  asyncHandler(async (req, res) => {
    const sessionId = req.body?.session_id;
    const session = await SessionLog.findByPk(sessionId);
    if (!session) return res.status(404).json({ message: "Session not found" });
    await session.update({
      face_snapshot: req.file ? req.file.path : req.body?.snapshot_url
    });
    return res.json(session);
  })
);

router.post(
  "/nda-sign",
  asyncHandler(async (req, res) => {
    const session = await SessionLog.findByPk(req.body?.session_id);
    if (!session) return res.status(404).json({ message: "Session not found" });
    await session.update({
      nda_signed: true,
      nda_signed_at: new Date()
    });
    return res.json(session);
  })
);

module.exports = router;
