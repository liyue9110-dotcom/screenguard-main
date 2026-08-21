const express = require("express");
const expressWs = require("express-ws");
const cors = require("cors");
const morgan = require("morgan");
const { DataTypes } = require("sequelize");
const fs = require("fs");
const path = require("path");
const config = require("./utils/app-config");
const { sequelize, Customer, License, VoiceCallLog } = require("./models");
const { getModuleLogger } = require("./utils/logger");
const createApiRouter = require("./api");
const MediaRelay = require("./relay/media-server");
const authService = require("./services/auth.service");
const licenseService = require("./services/license.service");
const viewerLockService = require("./services/viewer-lock.service");
const { setupSignalingServer } = require("./signaling/signaling-server");
const StreamController = require("./stream/stream-controller");
const { startDiscoveryServer } = require("./discovery/server-discovery");

let serverRuntime = null;
let heartbeatCleanupTimer = null;
const startupLogger = getModuleLogger("startup");

async function ensureDefaultLicense() {
  const licenseKey = String(config.get("provisioning.defaultLicenseKey") || "")
    .trim()
    .toUpperCase();
  if (!/^SG-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(licenseKey)) {
    startupLogger.warn("Default License provisioning skipped: invalid configured key");
    return;
  }

  const existingLicense = await License.findOne({ where: { license_key: licenseKey } });
  if (existingLicense) return;

  const [customer] = await Customer.findOrCreate({
    where: { name: "默认客户", company: "ScreenGuard" },
    defaults: {
      status: "active",
      notes: "服务端自动创建"
    }
  });
  await License.create({
    customer_id: customer.id,
    license_key: licenseKey,
    license_type: "yearly",
    start_date: "2026-01-01",
    end_date: "2099-12-31",
    status: "active"
  });
  startupLogger.info("Default License provisioned", {
    license: `${licenseKey.slice(0, 7)}***${licenseKey.slice(-4)}`
  });
}

function startHeartbeatCleanup() {
  if (heartbeatCleanupTimer) return;
  const intervalSec = Number(config.get("auth.heartbeatCheckIntervalSec") || 60);
  heartbeatCleanupTimer = setInterval(async () => {
    try {
      await licenseService.cleanupStaleSessions();
      viewerLockService.cleanupExpired();
    } catch (error) {
      console.error("Heartbeat cleanup failed", error);
    }
  }, intervalSec * 1000);
  if (typeof heartbeatCleanupTimer.unref === "function") heartbeatCleanupTimer.unref();
}

function stopHeartbeatCleanup() {
  if (!heartbeatCleanupTimer) return;
  clearInterval(heartbeatCleanupTimer);
  heartbeatCleanupTimer = null;
}

async function ensureSchemaPatches() {
  await sequelize.sync();

  const queryInterface = sequelize.getQueryInterface();
  const licenses = await queryInterface.describeTable("licenses");
  if (!licenses.allowed_ip) {
    await queryInterface.addColumn("licenses", "allowed_ip", {
      type: DataTypes.STRING(45),
      allowNull: true
    });
  }

  const sessionLogs = await queryInterface.describeTable("session_logs");
  if (!sessionLogs.photo_snapshot) {
    await queryInterface.addColumn("session_logs", "photo_snapshot", {
      type: DataTypes.STRING(500),
      allowNull: true
    });
  }
  if (!sessionLogs.nda_signed) {
    await queryInterface.addColumn("session_logs", "nda_signed", {
      type: DataTypes.BOOLEAN,
      defaultValue: false
    });
  }
  if (!sessionLogs.nda_signed_at) {
    await queryInterface.addColumn("session_logs", "nda_signed_at", {
      type: DataTypes.DATE,
      allowNull: true
    });
  }
  if (!sessionLogs.last_heartbeat_at) {
    await queryInterface.addColumn("session_logs", "last_heartbeat_at", {
      type: DataTypes.DATE,
      allowNull: true
    });
  } else {
    // Migrate existing DATE column to STRING(30) so we keep millisecond
    // precision. SQLite DATE columns truncate to whole seconds, which causes
    // false-positive "stale session" cleanup right at the timeout boundary.
    const columnType = String(sessionLogs.last_heartbeat_at.type || "").toUpperCase();
    if (columnType.includes("DATE") || columnType.includes("DATETIME")) {
      const [rows] = await sequelize.query(
        "SELECT id, last_heartbeat_at FROM session_logs WHERE last_heartbeat_at IS NOT NULL"
      );
      await queryInterface.changeColumn("session_logs", "last_heartbeat_at", {
        type: DataTypes.STRING(30),
        allowNull: true
      });
      for (const row of rows) {
        const iso = row.last_heartbeat_at instanceof Date
          ? row.last_heartbeat_at.toISOString()
          : new Date(row.last_heartbeat_at).toISOString();
        await sequelize.query(
          "UPDATE session_logs SET last_heartbeat_at = :iso WHERE id = :id",
          { replacements: { iso, id: row.id } }
        );
      }
    }
  }
  if (!sessionLogs.device_id) {
    await queryInterface.addColumn("session_logs", "device_id", {
      type: DataTypes.STRING(200),
      allowNull: true
    });
  }

  const securityAlerts = await queryInterface.describeTable("security_alerts");
  if (!securityAlerts.handled_at) {
    await queryInterface.addColumn("security_alerts", "handled_at", {
      type: DataTypes.DATE,
      allowNull: true
    });
  }
  if (!securityAlerts.handled_note) {
    await queryInterface.addColumn("security_alerts", "handled_note", {
      type: DataTypes.TEXT,
      allowNull: true
    });
  }
}

async function closeHttpServer(httpServer) {
  if (!httpServer) return;
  await new Promise((resolve) => {
    httpServer.close(() => resolve());
  });
}

async function startServerApp(options = {}) {
  if (serverRuntime) return serverRuntime;

  await sequelize.authenticate();
  await ensureSchemaPatches();
  await ensureDefaultLicense();

  const app = express();
  expressWs(app);

  app.use(cors());
  app.use(express.json({ limit: "10mb" }));
  app.use(express.urlencoded({ extended: true }));
  app.use(morgan("dev"));

  const uploadDir = process.env.SG_DATA_DIR
    ? path.join(process.env.SG_DATA_DIR, "uploads")
    : path.resolve(__dirname, "../uploads");
  fs.mkdirSync(uploadDir, { recursive: true });
  app.use("/uploads", express.static(uploadDir));

  const adminStaticCandidates = [
    path.resolve(__dirname, "../admin-web"),
    process.resourcesPath ? path.join(process.resourcesPath, "admin-web") : null,
    path.resolve(__dirname, "../../admin-web/dist")
  ].filter(Boolean);
  const adminStaticDir = adminStaticCandidates.find((dir) => fs.existsSync(path.join(dir, "index.html")));
  if (adminStaticDir) {
    app.use("/admin", express.static(adminStaticDir));
  }

  const activeVoiceLogs = new Map();
  const signaling = setupSignalingServer(app, {
    onVoiceEvent: async (payload) => {
      const sessionId = Number(payload.session_id || 0);
      if (!sessionId) return;

      if (payload.type === "call-request") {
        if (activeVoiceLogs.has(sessionId)) return;
        const row = await VoiceCallLog.create({
          session_id: sessionId,
          initiated_by: payload.from === "server" ? "server" : "client",
          start_time: new Date()
        }).catch(() => null);
        if (!row) return;
        activeVoiceLogs.set(sessionId, row.id);
        return;
      }

      if (!["call-end", "call-reject"].includes(payload.type)) return;
      const logId = activeVoiceLogs.get(sessionId);
      if (!logId) return;
      const row = await VoiceCallLog.findByPk(logId);
      if (!row || row.end_time) {
        activeVoiceLogs.delete(sessionId);
        return;
      }

      const endAt = new Date();
      const duration = Math.max(0, Math.floor((endAt - new Date(row.start_time)) / 1000));
      await row.update({ end_time: endAt, duration }).catch(() => null);
      activeVoiceLogs.delete(sessionId);
    }
  });

  const mediaRelay = new MediaRelay({
    authService,
    onStatusChange: signaling.broadcastStatus
  });
  viewerLockService.setReleaseHandler(({ reason }) => {
    mediaRelay.dropViewers(reason || "viewer-lock-released");
  });
  mediaRelay.start();

  const streamController = new StreamController({
    mediaRelay,
    onStatus: signaling.broadcastStatus
  });

  app.use("/api", createApiRouter(mediaRelay, streamController));

  app.use((error, _req, res, _next) => {
    console.error(error);
    res.status(500).json({ message: "Internal server error", detail: error.message });
  });

  const apiPort = options.apiPort || config.get("server.apiPort");
  const apiHost = options.host || config.get("server.host");

  const httpServer = await new Promise((resolve, reject) => {
    const server = app.listen(apiPort, apiHost, () => resolve(server));
    server.on("error", (error) => reject(error));
  }).catch(async (error) => {
    if (error.code === "EADDRINUSE" && options.allowPortInUse) {
      console.warn(`Server app port ${apiPort} is already in use, reusing existing process.`);
      return null;
    }

    streamController.shutdown();
    mediaRelay.stop();
    throw error;
  });

  const discoveryEnabled = !config.has("cloud.disableLanDiscovery") ||
    config.get("cloud.disableLanDiscovery") !== true;
  const discoveryServer = discoveryEnabled
    ? startDiscoveryServer({
        apiPort,
        httpFlvPort: config.get("server.httpFlvPort")
      })
    : { close: () => {} };

  serverRuntime = {
    app,
    httpServer,
    discoveryServer,
    mediaRelay,
    streamController,
    close: async () => {
      stopHeartbeatCleanup();
      streamController.shutdown();
      discoveryServer.close();
      mediaRelay.stop();
      viewerLockService.setReleaseHandler(null);
      await closeHttpServer(httpServer);
      serverRuntime = null;
    }
  };

  startHeartbeatCleanup();

  if (httpServer) {
    console.info(`Server app listening on http://${apiHost}:${apiPort}`);
  }

  return serverRuntime;
}

if (require.main === module) {
  startServerApp().catch((error) => {
    console.error("Failed to start server-app", error);
    process.exit(1);
  });

  const gracefulExit = async () => {
    if (serverRuntime) {
      await serverRuntime.close().catch(() => {});
    }
    process.exit(0);
  };

  process.on("SIGINT", gracefulExit);
  process.on("SIGTERM", gracefulExit);
}

module.exports = {
  startServerApp
};
