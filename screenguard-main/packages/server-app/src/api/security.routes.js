const express = require("express");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const { SecurityAlert, CameraSnapshot, SessionLog } = require("../models");
const asyncHandler = require("../utils/async-handler");
const cameraRecordingService = require("../services/camera-recording.service");

const uploadRoot = process.env.SG_DATA_DIR
  ? path.join(process.env.SG_DATA_DIR, "uploads")
  : path.resolve(__dirname, "../../uploads");
const snapshotRoot = path.join(uploadRoot, "snapshots");
const loginPhotoRoot = path.join(uploadRoot, "login-photos");
const liveFrameRoot = path.join(uploadRoot, "live-camera");

fs.mkdirSync(snapshotRoot, { recursive: true });
fs.mkdirSync(loginPhotoRoot, { recursive: true });
fs.mkdirSync(liveFrameRoot, { recursive: true });

function dateFolderName(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function toPublicPath(value = "") {
  if (!value) return value;
  const normalized = value.replace(/\\/g, "/");
  const marker = "/uploads/";
  const idx = normalized.lastIndexOf(marker);
  if (idx >= 0) return normalized.slice(idx);
  return normalized;
}

const storage = multer.diskStorage({
  destination(req, _file, cb) {
    const folder = dateFolderName();
    if (req.path.includes("camera-live-frame")) {
      cb(null, liveFrameRoot);
      return;
    }
    const base = req.path.includes("login-photo") ? loginPhotoRoot : snapshotRoot;
    const destination = path.join(base, folder);
    fs.mkdirSync(destination, { recursive: true });
    cb(null, destination);
  },
  filename(req, file, cb) {
    const ext = path.extname(file.originalname || ".jpg") || ".jpg";
    const sessionId = Number(req.body?.session_id || 0);
    if (req.path.includes("login-photo") && sessionId > 0) {
      cb(null, `${sessionId}${ext}`);
      return;
    }
    if (req.path.includes("camera-live-frame") && sessionId > 0) {
      cb(null, `${sessionId}.jpg`);
      return;
    }
    const ts = Date.now();
    if (sessionId > 0) {
      cb(null, `${sessionId}_${ts}${ext}`);
      return;
    }
    cb(null, `${ts}_${Math.random().toString(16).slice(2)}${ext}`);
  }
});

const upload = multer({ storage });
const chunkUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 12 * 1024 * 1024 }
});
const router = express.Router();

async function getAuthorizedClientSession(req, res) {
  if (req.admin) {
    res.status(403).json({ message: "Admin cannot upload client camera data" });
    return null;
  }
  const sessionId = Number(req.body?.session_id || 0);
  if (!sessionId) {
    res.status(400).json({ message: "session_id required" });
    return null;
  }
  const session = await SessionLog.findByPk(sessionId);
  if (!session || session.license_id !== req.user.licenseId) {
    res.status(403).json({ message: "No permission" });
    return null;
  }
  return session;
}

router.post(
  "/alerts",
  asyncHandler(async (req, res) => {
    if (req.admin) return res.status(403).json({ message: "Admin cannot report alert" });

    const row = await SecurityAlert.create({
      ...req.body,
      license_id: req.user.licenseId,
      alert_time: new Date()
    });

    res.status(201).json(row);
  })
);

router.get(
  "/alerts",
  asyncHandler(async (req, res) => {
    if (!req.admin) return res.status(403).json({ message: "Admin authorization required" });
    const rows = await SecurityAlert.findAll({ order: [["alert_time", "DESC"]] });
    res.json(rows);
  })
);

router.get(
  "/snapshots",
  asyncHandler(async (req, res) => {
    const limit = Math.min(50, Math.max(1, Number(req.query?.limit || 20)));
    const where = {};
    if (!req.admin) {
      const currentSession = await SessionLog.findOne({
        where: {
          license_id: req.user.licenseId,
          logout_time: null
        },
        order: [["login_time", "DESC"]]
      });
      if (!currentSession) return res.json([]);
      where.session_id = currentSession.id;
    } else if (req.query?.session_id) {
      where.session_id = Number(req.query.session_id);
    }

    const rows = await CameraSnapshot.findAll({
      where,
      order: [["captured_at", "DESC"]],
      limit
    });
    res.json(
      rows.map((row) => ({
        ...row.toJSON(),
        snapshot_url: toPublicPath(row.snapshot_url)
      }))
    );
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

    res.json(row);
  })
);

router.post(
  "/camera-snapshot",
  upload.single("file"),
  asyncHandler(async (req, res) => {
    if (req.admin) return res.status(403).json({ message: "Admin cannot upload snapshot" });
    const sessionId = Number(req.body?.session_id || 0);
    if (!sessionId) return res.status(400).json({ message: "session_id required" });
    const session = await SessionLog.findByPk(sessionId);
    if (!session || session.license_id !== req.user.licenseId) {
      return res.status(403).json({ message: "No permission" });
    }

    const snapshotUrl = req.file ? toPublicPath(req.file.path) : req.body?.snapshot_url;
    if (!snapshotUrl) return res.status(400).json({ message: "file or snapshot_url required" });

    const row = await CameraSnapshot.create({
      session_id: sessionId,
      snapshot_url: snapshotUrl
    });
    res.status(201).json(row);
  })
);

router.post(
  "/camera-live-frame",
  upload.single("file"),
  asyncHandler(async (req, res) => {
    const session = await getAuthorizedClientSession(req, res);
    if (!session) return;

    const frameUrl = req.file ? toPublicPath(req.file.path) : "";
    if (!frameUrl) return res.status(400).json({ message: "file required" });

    res.status(201).json({
      session_id: session.id,
      live_frame_url: frameUrl,
      updated_at: new Date().toISOString()
    });
  })
);

router.post(
  "/camera-recordings/start",
  asyncHandler(async (req, res) => {
    const session = await getAuthorizedClientSession(req, res);
    if (!session) return;

    const recording = cameraRecordingService.createRecording({
      sessionId: session.id,
      licenseId: req.user.licenseId,
      mimeType: req.body?.mime_type || "video/webm"
    });

    res.status(201).json(recording);
  })
);

router.post(
  "/camera-recordings/:id/chunk",
  chunkUpload.single("chunk"),
  asyncHandler(async (req, res) => {
    if (req.admin) return res.status(403).json({ message: "Admin cannot upload recording chunk" });
    if (!req.file?.buffer?.length) return res.status(400).json({ message: "chunk required" });

    try {
      const recording = cameraRecordingService.appendChunk({
        id: req.params.id,
        licenseId: req.user.licenseId,
        buffer: req.file.buffer
      });
      res.json(recording);
    } catch (error) {
      res.status(error.statusCode || 500).json({ message: error.message || "append recording chunk failed" });
    }
  })
);

router.post(
  "/camera-recordings/:id/stop",
  asyncHandler(async (req, res) => {
    if (req.admin) return res.status(403).json({ message: "Admin cannot stop recording" });

    try {
      const recording = cameraRecordingService.stopRecording({
        id: req.params.id,
        licenseId: req.user.licenseId
      });
      res.json(recording);
    } catch (error) {
      res.status(error.statusCode || 500).json({ message: error.message || "stop recording failed" });
    }
  })
);

router.post(
  "/login-photo",
  upload.single("file"),
  asyncHandler(async (req, res) => {
    if (req.admin) return res.status(403).json({ message: "Admin cannot upload login photo" });
    const sessionId = Number(req.body?.session_id || 0);
    if (!sessionId) return res.status(400).json({ message: "session_id required" });
    const session = await SessionLog.findByPk(sessionId);
    if (!session) return res.status(404).json({ message: "Session not found" });
    if (session.license_id !== req.user.licenseId) return res.status(403).json({ message: "No permission" });

    const photoUrl = req.file ? toPublicPath(req.file.path) : req.body?.snapshot_url;
    if (!photoUrl) return res.status(400).json({ message: "file or snapshot_url required" });

    await session.update({
      photo_snapshot: photoUrl
    });

    res.json({ ...session.toJSON(), photo_snapshot: toPublicPath(session.photo_snapshot) });
  })
);

router.post(
  "/nda-sign",
  asyncHandler(async (req, res) => {
    if (req.admin) return res.status(403).json({ message: "Admin cannot sign nda" });
    const session = await SessionLog.findByPk(req.body?.session_id);
    if (!session) return res.status(404).json({ message: "Session not found" });

    await session.update({ nda_signed: true, nda_signed_at: new Date() });
    res.json(session);
  })
);

module.exports = router;
