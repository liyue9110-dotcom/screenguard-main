const express = require("express");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const asyncHandler = require("../utils/async-handler");
const { requireAdminAuth } = require("../middleware/auth.middleware");
const updateCenter = require("../services/update-center.service");

const router = express.Router();
const tempRoot = path.join(updateCenter.updateRoot, "incoming");
const upload = multer({
  dest: tempRoot,
  limits: { fileSize: 1024 * 1024 * 1024 },
  fileFilter: (_req, file, callback) => {
    if (path.extname(String(file.originalname || "")).toLowerCase() !== ".exe") {
      callback(new Error("ONLY_WINDOWS_INSTALLER_ALLOWED"));
      return;
    }
    callback(null, true);
  }
});

function requestApiBase(req) {
  const forwardedProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
  const protocol = forwardedProto || req.protocol || "http";
  return `${protocol}://${req.get("host")}`;
}

router.get("/check", (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    res.json(updateCenter.checkForUpdate({
      app: req.query.app,
      channel: req.query.channel || "stable",
      currentVersion: req.query.currentVersion,
      apiBase: requestApiBase(req)
    }));
  } catch (error) {
    next(error);
  }
});

router.get("/download/:app/:channel/:file", (req, res, next) => {
  try {
    const release = updateCenter.getRelease(req.params.app, req.params.channel);
    if (!release || release.fileName !== req.params.file) {
      res.status(404).json({ message: "UPDATE_NOT_FOUND" });
      return;
    }
    const filePath = updateCenter.resolveReleaseFile(release);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ message: "UPDATE_FILE_NOT_FOUND" });
      return;
    }
    res.set("Cache-Control", "public, max-age=3600, immutable");
    res.download(filePath, release.fileName);
  } catch (error) {
    next(error);
  }
});

router.get("/admin", requireAdminAuth, (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(updateCenter.listReleases(requestApiBase(req)));
});

router.post(
  "/admin/publish",
  requireAdminAuth,
  upload.single("installer"),
  asyncHandler(async (req, res) => {
    try {
      const release = await updateCenter.publishRelease({ fields: req.body, file: req.file });
      res.json({ ok: true, release });
    } catch (error) {
      try { if (req.file?.path) fs.unlinkSync(req.file.path); } catch (_cleanupError) {}
      throw error;
    }
  })
);

router.delete("/admin/:app/:channel", requireAdminAuth, (req, res, next) => {
  try {
    res.json(updateCenter.unpublishRelease(req.params.app, req.params.channel));
  } catch (error) {
    next(error);
  }
});

module.exports = router;
