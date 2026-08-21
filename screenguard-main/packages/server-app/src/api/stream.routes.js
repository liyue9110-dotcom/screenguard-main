const express = require("express");
const asyncHandler = require("../utils/async-handler");
const { requireClientAuth } = require("../middleware/auth.middleware");
const viewerLockService = require("../services/viewer-lock.service");
const licenseService = require("../services/license.service");

module.exports = function createStreamRoutes(mediaRelay, streamController) {
  const router = express.Router();

  async function acquireViewerLock(req, res) {
    const activeSession = await licenseService.validateActiveSession(
      req.user?.sessionId,
      req.user?.licenseId
    );
    if (!activeSession.ok) {
      return res.status(401).json({
        ok: false,
        code: activeSession.code,
        message: "登录会话已失效，请重新登录"
      });
    }
    const result = viewerLockService.acquire({
      sessionId: req.user?.sessionId,
      licenseId: req.user?.licenseId,
      deviceId: activeSession.session?.device_id || req.user?.deviceId
    });
    if (result.ok) {
      return res.json({ ok: true, slot_free: true, viewer_lock: result.lock });
    }
    const status = result.code === "VIEWER_OCCUPIED" ? 409 : 401;
    return res.status(status).json({
      ok: false,
      code: result.code,
      message: result.message || "无法取得观看权限",
      viewer_lock: result.lock || viewerLockService.getStatus()
    });
  }

  router.get(
    "/status",
    asyncHandler(async (_req, res) => {
      res.json(mediaRelay.getStatus());
    })
  );

  router.get(
    "/viewer-slot",
    requireClientAuth,
    asyncHandler(async (_req, res) => {
      return await acquireViewerLock(_req, res);
    })
  );

  router.post(
    "/viewer-lock/acquire",
    requireClientAuth,
    asyncHandler(async (req, res) => await acquireViewerLock(req, res))
  );

  router.get(
    "/viewer-lock/status",
    asyncHandler(async (req, res) => {
      const owner = {
        sessionId: req.user?.sessionId,
        licenseId: req.user?.licenseId,
        deviceId: req.user?.deviceId
      };
      res.json({
        ok: true,
        owned: req.admin ? false : viewerLockService.isOwner(owner),
        viewer_lock: viewerLockService.getStatus({ connected: mediaRelay.viewerCount > 0 })
      });
    })
  );

  router.post(
    "/viewer-lock/force-release",
    asyncHandler(async (req, res) => {
      if (!req.admin) return res.status(403).json({ message: "Admin authorization required" });
      const result = viewerLockService.forceRelease("admin-force-release");
      res.json(result);
    })
  );

  router.get(
    "/runtime",
    asyncHandler(async (_req, res) => {
      res.json(streamController.getRuntime());
    })
  );

  router.get(
    "/options",
    asyncHandler(async (_req, res) => {
      res.json(streamController.getOptions());
    })
  );

  router.get(
    "/info",
    asyncHandler(async (_req, res) => {
      res.json(mediaRelay.getStreamInfo());
    })
  );

  router.post(
    "/source",
    asyncHandler(async (req, res) => {
      if (!req.admin) return res.status(403).json({ message: "Admin authorization required" });
      const source = streamController.setSource({
        mode: req.body?.mode,
        id: req.body?.id,
        name: req.body?.name,
        titleCandidates: req.body?.sourceTitleCandidates
      });
      if (req.body?.region !== undefined) {
        streamController.setRegion(req.body?.region);
      }
      res.json(source);
    })
  );

  router.post(
    "/config",
    asyncHandler(async (req, res) => {
      if (!req.admin) return res.status(403).json({ message: "Admin authorization required" });
      const cfg = streamController.setConfig({
        resolution: req.body?.resolution,
        fps: req.body?.fps,
        bitrate: req.body?.bitrate
      });
      res.json(cfg);
    })
  );

  router.post(
    "/streaming-config",
    asyncHandler(async (req, res) => {
      if (!req.admin) return res.status(403).json({ message: "Admin authorization required" });
      const cfg = streamController.setStreamingConfig({
        encoder: req.body?.encoder,
        hwaccel: req.body?.hwaccel,
        enableRecording: req.body?.enableRecording,
        outputs: req.body?.outputs,
        overlay: req.body?.overlay,
        recordingSegmentTime: req.body?.recordingSegmentTime
      });
      res.json(cfg);
    })
  );

  router.post(
    "/overlay",
    asyncHandler(async (req, res) => {
      if (!req.admin) return res.status(403).json({ message: "Admin authorization required" });
      const overlay = streamController.setOverlayConfig({
        enabled: req.body?.enabled,
        timestamp: req.body?.timestamp,
        title: req.body?.title,
        watermarkImage: req.body?.watermarkImage
      });
      res.json(overlay);
    })
  );

  router.post(
    "/outputs",
    asyncHandler(async (req, res) => {
      if (!req.admin) return res.status(403).json({ message: "Admin authorization required" });
      const output = req.body;
      const outputs = streamController.addOutput(output);
      res.json(outputs);
    })
  );

  router.delete(
    "/outputs/:index",
    asyncHandler(async (req, res) => {
      if (!req.admin) return res.status(403).json({ message: "Admin authorization required" });
      const index = parseInt(req.params.index, 10);
      const outputs = streamController.removeOutput(index);
      res.json(outputs);
    })
  );

  router.get(
    "/recording/status",
    asyncHandler(async (_req, res) => {
      const pusher = streamController.pusher;
      if (pusher && pusher.recordingService) {
        res.json(pusher.recordingService.getStatus());
      } else {
        res.json({ isRecording: false, sessions: [], baseDir: './recordings', diskUsageBytes: 0 });
      }
    })
  );

  router.post(
    "/recording/cleanup",
    asyncHandler(async (req, res) => {
      if (!req.admin) return res.status(403).json({ message: "Admin authorization required" });
      const pusher = streamController.pusher;
      if (!pusher || !pusher.recordingService) {
        return res.status(500).json({ message: "Recording service not available" });
      }
      const maxAgeDays = Number(req.body?.maxAgeDays) || 30;
      const cleaned = pusher.recordingService.cleanupOldRecordings(maxAgeDays);
      res.json({ cleaned, maxAgeDays });
    })
  );

  router.post(
    "/start",
    asyncHandler(async (req, res) => {
      if (!req.admin) return res.status(403).json({ message: "Admin authorization required" });
      const runtime = await streamController.start({
        captureMode: req.body?.captureMode,
        sourceId: req.body?.sourceId,
        sourceName: req.body?.sourceName,
        sourceTitleCandidates: req.body?.sourceTitleCandidates,
        captureBackend: req.body?.captureBackend,
        region: req.body?.region,
        resolution: req.body?.resolution,
        fps: req.body?.fps,
        bitrate: req.body?.bitrate
      });
      res.json(runtime);
    })
  );

  router.post(
    "/stop",
    asyncHandler(async (req, res) => {
      if (!req.admin) return res.status(403).json({ message: "Admin authorization required" });
      const runtime = streamController.stop();
      res.json(runtime);
    })
  );

  return router;
};
