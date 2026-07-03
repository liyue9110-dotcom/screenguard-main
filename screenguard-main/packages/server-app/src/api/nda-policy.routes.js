const express = require("express");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const asyncHandler = require("../utils/async-handler");
const { requireAdminAuth } = require("../middleware/auth.middleware");
const { policyRoot, getPublicPolicy, getAdminPolicy, updatePolicy } = require("../services/nda-policy.service");

const router = express.Router();

const storage = multer.diskStorage({
  destination(_req, _file, cb) {
    fs.mkdirSync(policyRoot, { recursive: true });
    cb(null, policyRoot);
  },
  filename(_req, file, cb) {
    const ext = path.extname(file.originalname || ".docx") || ".docx";
    cb(null, `nda-policy-${Date.now()}${ext.toLowerCase()}`);
  }
});

const upload = multer({
  storage,
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    const allowedExt = new Set([".pdf", ".doc", ".docx"]);
    const allowedMime = new Set([
      "application/pdf",
      "application/msword",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    ]);
    if (!allowedExt.has(ext) && !allowedMime.has(file.mimetype)) {
      cb(new Error("ONLY_POLICY_DOCUMENT_ALLOWED"));
      return;
    }
    cb(null, true);
  },
  limits: { fileSize: 20 * 1024 * 1024 }
});

router.get(
  "/",
  asyncHandler(async (_req, res) => {
    res.json(getPublicPolicy());
  })
);

router.get(
  "/admin",
  requireAdminAuth,
  asyncHandler(async (_req, res) => {
    res.json(getAdminPolicy());
  })
);

router.post(
  "/",
  requireAdminAuth,
  upload.single("document"),
  asyncHandler(async (req, res) => {
    const title = String(req.body?.title || "").trim();
    const text = String(req.body?.text || "").trim();
    const documentPath = req.file?.path || null;
    const updated = updatePolicy({
      title,
      text,
      documentPath,
      updatedBy: "admin"
    });
    res.json(updated);
  })
);

module.exports = router;
