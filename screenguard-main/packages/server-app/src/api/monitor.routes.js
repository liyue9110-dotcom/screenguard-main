const express = require("express");
const fs = require("fs");
const path = require("path");
const { Op } = require("sequelize");
const { SessionLog, CameraSnapshot, SecurityAlert, VoiceCallLog, License, Customer } = require("../models");
const asyncHandler = require("../utils/async-handler");
const { getModuleLogger } = require("../utils/logger");
const cameraRecordingService = require("../services/camera-recording.service");

const logger = getModuleLogger("monitor");

function startOfDay() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function toPublicPath(value = "") {
  if (!value) return value;
  const normalized = value.replace(/\\/g, "/");
  const marker = "/uploads/";
  const idx = normalized.lastIndexOf(marker);
  if (idx >= 0) return normalized.slice(idx);
  return normalized;
}

function getUploadRoot() {
  return process.env.SG_DATA_DIR
    ? path.join(process.env.SG_DATA_DIR, "uploads")
    : path.resolve(__dirname, "../../uploads");
}

function getLiveCameraFrame(sessionId) {
  if (!sessionId) return null;
  const filePath = path.join(getUploadRoot(), "live-camera", `${sessionId}.jpg`);
  if (!fs.existsSync(filePath)) return null;
  const stat = fs.statSync(filePath);
  return {
    session_id: Number(sessionId),
    frame_url: `/uploads/live-camera/${sessionId}.jpg`,
    updated_at: stat.mtime.toISOString(),
    size_bytes: stat.size
  };
}

module.exports = function createMonitorRoutes(mediaRelay) {
  const router = express.Router();
  const safe = async (name, fn, fallback) => {
    try {
      return await fn();
    } catch (error) {
      logger.warn("Monitor query fallback triggered", {
        query: name,
        error: error?.message || String(error)
      });
      return fallback;
    }
  };

  router.get(
    "/overview",
    asyncHandler(async (_req, res) => {
      if (!_req.admin) return res.status(403).json({ message: "Admin authorization required" });
      const startedAt = Date.now();

      const activeSession = await safe("activeSession", () => SessionLog.findOne({
        where: { logout_time: { [Op.is]: null } },
        include: [{ model: License, include: [{ model: Customer }] }],
        order: [["login_time", "DESC"]]
      }), null);

      const now = new Date();
      const watchDurationSec = activeSession
        ? Math.max(0, Math.floor((now - new Date(activeSession.login_time)) / 1000))
        : 0;

      const loginWhere = {
        login_time: { [Op.gte]: startOfDay() }
      };
      if (activeSession?.license_id) loginWhere.license_id = activeSession.license_id;

      const todayLoginCount = await safe("todayLoginCount", () => SessionLog.count({ where: loginWhere }), 0);

      const snapshotWhere = {};
      if (activeSession?.id) snapshotWhere.session_id = activeSession.id;
      const snapshots = await safe("snapshots", () => CameraSnapshot.findAll({
        where: snapshotWhere,
        order: [["captured_at", "DESC"]],
        limit: 10
      }), []);

      const alertsWhere = {};
      if (activeSession?.license_id) alertsWhere.license_id = activeSession.license_id;
      const alerts = await safe("alerts", () => SecurityAlert.findAll({
        where: alertsWhere,
        order: [
          ["handled", "ASC"],
          ["alert_time", "DESC"]
        ],
        limit: 20
      }), []);

      const todayVoiceCalls = await safe("todayVoiceCalls", () => VoiceCallLog.count({
        where: { start_time: { [Op.gte]: startOfDay() } }
      }), 0);

      const streamStatus = mediaRelay.getStatus();
      const liveCamera = activeSession?.id ? getLiveCameraFrame(activeSession.id) : null;
      const cameraRecordings = activeSession?.id
        ? cameraRecordingService.getRecentRecordings({ sessionId: activeSession.id, limit: 5 })
        : [];

      logger.apiCall("GET", "/api/monitor/overview", 200, Date.now() - startedAt, {
        online: !!activeSession,
        snapshots: snapshots.length,
        alerts: alerts.length
      });

      res.json({
        client: {
          online: !!activeSession,
          ip: activeSession?.ip_address || null,
          session_id: activeSession?.id || null,
          license_id: activeSession?.license_id || null,
          customer: activeSession?.License?.Customer
            ? {
                id: activeSession.License.Customer.id,
                name: activeSession.License.Customer.name,
                company: activeSession.License.Customer.company
              }
            : null
        },
        watch: {
          duration_sec: watchDurationSec,
          today_login_count: todayLoginCount
        },
        stream: streamStatus,
        voice: {
          today_calls: todayVoiceCalls
        },
        camera_live: liveCamera,
        camera_recordings: cameraRecordings,
        snapshots: snapshots.map((row) => ({
          id: row.id,
          session_id: row.session_id,
          captured_at: row.captured_at,
          snapshot_url: toPublicPath(row.snapshot_url)
        })),
        alerts: alerts.map((row) => ({
          id: row.id,
          session_id: row.session_id,
          alert_type: row.alert_type,
          alert_time: row.alert_time,
          details: row.details,
          snapshot: toPublicPath(row.snapshot),
          handled: row.handled,
          handled_at: row.handled_at,
          handled_note: row.handled_note
        }))
      });
    })
  );

  return router;
};
