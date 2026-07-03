const NodeMediaServer = require("node-media-server");
const MediaContext = require("node-media-server/src/core/context");
const config = require("../utils/app-config");
const { verifyHostPublishToken } = require("../utils/host-token");
const { getModuleLogger } = require("../utils/logger");

const logger = getModuleLogger("media-relay");
const VIEWER_RESERVATION_TIMEOUT_MS = 10000;

class MediaRelay {
  constructor({ authService, onStatusChange }) {
    this.authService = authService;
    this.onStatusChange = onStatusChange;
    this.status = "stopped";
    this.viewerCount = 0;
    this.activeViewerSessions = new Set();
    this.pendingViewerSessions = new Set();
    this.pendingViewerTimers = new Map();
    this.streamInfo = {
      resolution: config.get("capture.defaultResolution"),
      fps: config.get("capture.defaultFps"),
      bitrate: config.get("capture.defaultBitrate")
    };

    this.nms = new NodeMediaServer({
      rtmp: {
        port: config.get("server.rtmpPort"),
        chunk_size: 60000,
        gop_cache: true,
        ping: 30,
        ping_timeout: 60
      },
      http: {
        port: config.get("server.httpFlvPort"),
        allow_origin: "*",
        mediaroot: "./media"
      }
    });

    this._bindEvents();
  }

  _emitStatus(extra = {}) {
    if (typeof this.onStatusChange === "function") {
      this.onStatusChange({
        type: "stream-status",
        status: this.status,
        viewerCount: this.viewerCount,
        streamInfo: this.streamInfo,
        updatedAt: new Date().toISOString(),
        ...extra
      });
    }
  }

  _getSession(sessionId) {
    if (typeof this.nms.getSession === "function") {
      return this.nms.getSession(sessionId);
    }
    return MediaContext.sessions.get(sessionId) || null;
  }

  _reject(sessionId) {
    const session = this._getSession(sessionId);
    if (session) session.reject();
  }

  _syncViewerCount(reason = "viewer-sync") {
    this.viewerCount = this.activeViewerSessions.size + this.pendingViewerSessions.size;
    this._emitStatus({ reason });
  }

  _hasViewerSlot() {
    return this.activeViewerSessions.size + this.pendingViewerSessions.size < 1;
  }

  hasViewerSlot() {
    return this._hasViewerSlot();
  }

  _reserveViewer(sessionId, meta = {}) {
    if (!this._hasViewerSlot()) return false;
    this.pendingViewerSessions.add(sessionId);
    const timer = setTimeout(() => {
      if (!this.pendingViewerSessions.has(sessionId)) return;
      this.pendingViewerSessions.delete(sessionId);
      this.pendingViewerTimers.delete(sessionId);
      logger.warn("Viewer reservation expired before postPlay", { sessionId, ...meta });
      this._syncViewerCount("viewer-reservation-expired");
    }, VIEWER_RESERVATION_TIMEOUT_MS);
    if (typeof timer.unref === "function") timer.unref();
    this.pendingViewerTimers.set(sessionId, timer);
    this._syncViewerCount("viewer-reserved");
    return true;
  }

  _promoteViewer(sessionId) {
    const timer = this.pendingViewerTimers.get(sessionId);
    if (timer) clearTimeout(timer);
    this.pendingViewerTimers.delete(sessionId);
    this.pendingViewerSessions.delete(sessionId);
    this.activeViewerSessions.add(sessionId);
    this._syncViewerCount("viewer-join");
  }

  _releaseViewer(sessionId, reason = "viewer-leave") {
    const timer = this.pendingViewerTimers.get(sessionId);
    if (timer) clearTimeout(timer);
    this.pendingViewerTimers.delete(sessionId);
    this.pendingViewerSessions.delete(sessionId);
    this.activeViewerSessions.delete(sessionId);
    this._syncViewerCount(reason);
  }

  _resetViewers(reason = "viewer-reset", extra = {}) {
    for (const timer of this.pendingViewerTimers.values()) {
      clearTimeout(timer);
    }
    this.pendingViewerTimers.clear();
    this.pendingViewerSessions.clear();
    this.activeViewerSessions.clear();
    this.viewerCount = 0;
    this._emitStatus({ reason, ...extra });
  }

  _isLocalPublish(sessionId) {
    const session = this._getSession(sessionId);
    if (!session) return true;
    const remoteAddress = session?.socket?.remoteAddress || "";
    return (
      remoteAddress === "::1" ||
      remoteAddress === "127.0.0.1" ||
      remoteAddress === "::ffff:127.0.0.1"
    );
  }

  _handlePrePlay(id, streamPath, args = {}) {
    if (streamPath !== "/live/main") {
      this._reject(id);
      return;
    }

    const remoteIp = this._getSession(id)?.socket?.remoteAddress || "";
    const verified = this.authService.verifyPlayToken(args?.token, remoteIp);
    if (!verified.ok) {
      logger.warn("Viewer rejected by play token", {
        sessionId: id,
        remoteIp,
        reason: verified.reason
      });
      this._reject(id);
      return;
    }
    if (!this._reserveViewer(id, { remoteIp, licenseId: verified.payload?.licenseId })) {
      logger.warn("Viewer rejected because exclusive slot is occupied", {
        sessionId: id,
        remoteIp,
        activeViewers: this.activeViewerSessions.size,
        pendingViewers: this.pendingViewerSessions.size
      });
      this._reject(id);
    }
  }

  _bindEvents() {
    this.nms.on("prePublish", (id, streamPath, args) => {
      if (streamPath !== "/live/main" || !this._isLocalPublish(id)) {
        this._reject(id);
        return;
      }

      const verified = verifyHostPublishToken(args?.token, "main");
      if (!verified.ok) {
        this._reject(id);
      }
    });

    this.nms.on("postPublish", (_id, streamPath) => {
      if (streamPath !== "/live/main") return;
      this.status = "streaming";
      this._emitStatus({ reason: "publish-start" });
    });

    this.nms.on("donePublish", (_id, streamPath) => {
      if (streamPath !== "/live/main") return;
      this.status = "stopped";
      this._resetViewers("publish-stop");
    });

    this.nms.on("prePlay", (id, streamPath, args) => this._handlePrePlay(id, streamPath, args));

    this.nms.on("postPlay", (id, streamPath) => {
      if (streamPath !== "/live/main") return;
      this._promoteViewer(id);
    });

    this.nms.on("donePlay", (id, streamPath) => {
      if (streamPath !== "/live/main") return;
      this._releaseViewer(id, "viewer-leave");
    });
  }

  start() {
    this.nms.run();
  }

  stop() {
    if (typeof this.nms.stop === "function") {
      this.nms.stop();
    }
    this.status = "stopped";
    this._resetViewers("relay-stop");
  }

  /**
   * Returns true if NMS currently holds an active local RTMP publisher
   * session for /live/main. Used by the stream controller to wait out
   * RTMP teardown latency before kicking off the next ffmpeg; without
   * this, a fast stop→start chain trips "Conversion failed!" on the new
   * publisher because NMS still has the previous session's channel
   * reserved.
   */
  hasLocalPublisher() {
    try {
      const sessions = MediaContext?.sessions;
      if (!sessions || typeof sessions.values !== "function") return false;
      for (const session of sessions.values()) {
        if (!session) continue;
        if (session.streamPath !== "/live/main") continue;
        if (!session.isPublisher) continue;
        const remoteAddress = session?.socket?.remoteAddress || "";
        if (
          remoteAddress === "::1" ||
          remoteAddress === "127.0.0.1" ||
          remoteAddress === "::ffff:127.0.0.1"
        ) {
          return true;
        }
      }
    } catch (_error) {
      // MediaContext shape is internal to node-media-server; never crash
      // the stream controller over an introspection failure.
    }
    return false;
  }

  dropViewers(reason = "viewer-reset") {
    let closed = 0;
    for (const session of MediaContext.sessions.values()) {
      if (session?.streamPath !== "/live/main" || session?.isPublisher) continue;
      if (typeof session.close === "function") {
        session.close();
        closed += 1;
      }
    }
    this._resetViewers(reason, closed > 0 ? { closedViewers: closed } : {});
    return closed;
  }

  getStatus() {
    return {
      status: this.status,
      viewer_count: this.viewerCount,
      slot_free: this.hasViewerSlot(),
      stream_name: "main"
    };
  }

  setStreamInfo(info = {}) {
    this.streamInfo = {
      ...this.streamInfo,
      ...info
    };
    this._emitStatus({ reason: "stream-config-updated" });
  }

  getStreamInfo() {
    return {
      ...this.streamInfo,
      stream_url: `http://{server-ip}:${config.get("server.httpFlvPort")}/live/main.flv`
    };
  }
}

module.exports = MediaRelay;
