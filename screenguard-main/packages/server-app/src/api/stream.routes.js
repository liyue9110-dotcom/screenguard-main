const express = require("express");
const asyncHandler = require("../utils/async-handler");
const { requireClientAuth } = require("../middleware/auth.middleware");

module.exports = function createStreamRoutes(mediaRelay, streamController) {
  const router = express.Router();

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
      if (mediaRelay.hasViewerSlot()) {
        return res.json({ ok: true, slot_free: true });
      }
      return res.status(409).json({
        ok: false,
        code: "VIEWER_OCCUPIED",
        message: "当前已经有设备登录，请退出当前设备"
      });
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
