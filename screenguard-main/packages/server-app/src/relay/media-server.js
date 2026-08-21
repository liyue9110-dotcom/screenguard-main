const NodeMediaServer = require("node-media-server");
const MediaContext = require("node-media-server/src/core/context");
const config = require("../utils/app-config");
const { verifyHostPublishToken } = require("../utils/host-token");
const { getModuleLogger } = require("../utils/logger");
const viewerLockService = require("../services/viewer-lock.service");

const logger = getModuleLogger("media-relay");
const VIEWER_RESERVATION_TIMEOUT_MS = 10000;
// Node-Media-Server v4 no longer consumes the legacy rtmp.ping and
// rtmp.ping_timeout settings.  Without an application-level socket timeout,
// an interrupted WAN publisher can remain registered forever and every later
// push is rejected with "streamPath=/live/main already has a publisher".
const REMOTE_PUBLISH_IDLE_TIMEOUT_MS = 30000;

function safeSecretEquals(actual, expected) {
  const actualBuffer = Buffer.from(String(actual || ""));
  const expectedBuffer = Buffer.from(String(expected || ""));
  return actualBuffer.length > 0 &&
    actualBuffer.length === expectedBuffer.length &&
    require("crypto").timingSafeEqual(actualBuffer, expectedBuffer);
}

class MediaRelay {
  constructor({ authService, onStatusChange }) {
    this.authService = authService;
    this.onStatusChange = onStatusChange;
    this.status = "stopped";
    this.viewerCount = 0;
    this.activeViewerSessions = new Set();
    this.pendingViewerSessions = new Set();
    this.pendingViewerTimers = new Map();
    this.viewerSessionOwners = new Map();
    this.rejectedViewerSessions = new Set();
    this.rejectedPublisherSessions = new Set();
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
    if (sessionId && typeof sessionId === "object") return sessionId;
    if (typeof this.nms.getSession === "function") {
      return this.nms.getSession(sessionId);
    }
    return MediaContext.sessions.get(sessionId) || null;
  }

  _reject(sessionId) {
    const session = this._getSession(sessionId);
    if (!session) return;
    if (typeof session.reject === "function") {
      session.reject();
      return;
    }
    if (typeof session.close === "function") {
      session.close();
      return;
    }
    session.socket?.destroy?.();
  }

  _rejectPublisher(sessionOrId) {
    const session = this._getSession(sessionOrId);
    const id = session?.id || sessionOrId;
    if (id) this.rejectedPublisherSessions.add(id);
    this._reject(session || id);
    const cleanupTimer = setTimeout(() => {
      if (id) this.rejectedPublisherSessions.delete(id);
    }, 10000);
    if (typeof cleanupTimer.unref === "function") cleanupTimer.unref();
  }

  _rejectViewer(sessionOrId) {
    const session = this._getSession(sessionOrId);
    const id = session?.id || sessionOrId;
    if (id) this.rejectedViewerSessions.add(id);
    this._releaseViewer(id, "viewer-rejected");
    this._reject(session || id);
    const cleanupTimer = setTimeout(() => {
      if (id) this.rejectedViewerSessions.delete(id);
    }, 10000);
    if (typeof cleanupTimer.unref === "function") cleanupTimer.unref();
  }

  _getRemoteIp(session) {
    return session?.socket?.remoteAddress ||
      session?.req?.socket?.remoteAddress ||
      session?.res?.socket?.remoteAddress ||
      "";
  }

  _syncViewerCount(reason = "viewer-sync") {
    this.viewerCount = this.activeViewerSessions.size + this.pendingViewerSessions.size;
    this._emitStatus({ reason });
  }

  _sameViewerOwner(left = {}, right = {}) {
    const leftSessionId = Number(left.authSessionId || 0);
    const rightSessionId = Number(right.authSessionId || 0);
    if (leftSessionId > 0 && leftSessionId === rightSessionId) return true;
    const sameLicensedDevice = !!left.deviceId && !!right.deviceId &&
      left.deviceId === right.deviceId &&
      Number(left.licenseId || 0) > 0 &&
      Number(left.licenseId || 0) === Number(right.licenseId || 0);
    return sameLicensedDevice;
  }

  _hasViewerSlot(owner = {}) {
    const occupied = this.activeViewerSessions.size + this.pendingViewerSessions.size;
    if (occupied < 1) return true;
    if (!Number(owner.authSessionId || 0)) return false;
    const occupiedIds = new Set([...this.activeViewerSessions, ...this.pendingViewerSessions]);
    return [...occupiedIds].every((id) => this._sameViewerOwner(this.viewerSessionOwners.get(id), owner));
  }

  hasViewerSlot(owner = {}) {
    return this._hasViewerSlot(owner);
  }

  _dropPriorViewerForOwner(owner = {}) {
    for (const [id, existingOwner] of this.viewerSessionOwners.entries()) {
      if (!this._sameViewerOwner(existingOwner, owner)) continue;
      const priorSession = this._getSession(id);
      if (priorSession && typeof priorSession.close === "function") priorSession.close();
      this._releaseViewer(id, "viewer-replaced-by-same-session");
    }
  }

  _reserveViewer(sessionId, meta = {}) {
    const owner = {
      licenseId: Number(meta.licenseId || 0) || null,
      authSessionId: Number(meta.authSessionId || 0) || null,
      deviceId: String(meta.deviceId || "").trim() || null
    };
    if (!this._hasViewerSlot(owner)) return false;
    this._dropPriorViewerForOwner(owner);
    this.viewerSessionOwners.set(sessionId, owner);
    this.pendingViewerSessions.add(sessionId);
    const timer = setTimeout(() => {
      if (!this.pendingViewerSessions.has(sessionId)) return;
      this.pendingViewerSessions.delete(sessionId);
      this.pendingViewerTimers.delete(sessionId);
      this.viewerSessionOwners.delete(sessionId);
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
    this.viewerSessionOwners.delete(sessionId);
    this._syncViewerCount(reason);
  }

  _resetViewers(reason = "viewer-reset", extra = {}) {
    for (const timer of this.pendingViewerTimers.values()) {
      clearTimeout(timer);
    }
    this.pendingViewerTimers.clear();
    this.pendingViewerSessions.clear();
    this.activeViewerSessions.clear();
    this.viewerSessionOwners.clear();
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

  _handlePrePlay(sessionOrId, legacyStreamPath, legacyArgs = {}) {
    const session = this._getSession(sessionOrId);
    const id = session?.id || sessionOrId;
    const streamPath = session?.streamPath || legacyStreamPath;
    const args = session?.streamQuery || legacyArgs;
    if (streamPath !== "/live/main") {
      this._rejectViewer(session || id);
      return;
    }

    const remoteIp = this._getRemoteIp(session);
    const verified = this.authService.verifyPlayToken(args?.token, remoteIp);
    if (!verified.ok) {
      logger.warn("Viewer rejected by play token", {
        sessionId: id,
        remoteIp,
        reason: verified.reason
      });
      this._rejectViewer(session || id);
      return;
    }
    const viewerOwner = {
      sessionId: verified.payload?.sessionId,
      licenseId: verified.payload?.licenseId,
      deviceId: verified.payload?.deviceId
    };
    if (!viewerLockService.isOwner(viewerOwner)) {
      logger.warn("Viewer rejected because it does not own the viewer lock", {
        sessionId: id,
        authSessionId: verified.payload?.sessionId,
        licenseId: verified.payload?.licenseId,
        remoteIp
      });
      this._rejectViewer(session || id);
      return;
    }
    if (!this._reserveViewer(id, {
      remoteIp,
      licenseId: verified.payload?.licenseId,
      authSessionId: verified.payload?.sessionId,
      deviceId: verified.payload?.deviceId
    })) {
      logger.warn("Viewer rejected because exclusive slot is occupied", {
        sessionId: id,
        remoteIp,
        activeViewers: this.activeViewerSessions.size,
        pendingViewers: this.pendingViewerSessions.size
      });
      this._rejectViewer(session || id);
    }
  }

  _allowRemotePublish(args = {}) {
    const enabled = config.has("cloud.acceptRemotePublish") &&
      config.get("cloud.acceptRemotePublish") === true;
    if (!enabled) return false;
    const expectedKey = config.has("cloud.ingestKey")
      ? config.get("cloud.ingestKey")
      : "";
    return safeSecretEquals(args?.ingestKey, expectedKey);
  }

  _bindEvents() {
    this.nms.on("prePublish", (sessionOrId, legacyStreamPath, legacyArgs) => {
      const session = this._getSession(sessionOrId);
      const id = session?.id || sessionOrId;
      const streamPath = session?.streamPath || legacyStreamPath;
      const args = session?.streamQuery || legacyArgs || {};
      if (streamPath !== "/live/main") {
        this._rejectPublisher(session || id);
        return;
      }

      if (!this._isLocalPublish(session || id)) {
        if (!this._allowRemotePublish(args)) {
          logger.warn("Remote publisher rejected", {
            sessionId: id,
            remoteIp: session?.socket?.remoteAddress || session?.ip || ""
          });
          this._rejectPublisher(session || id);
          return;
        }

        const socket = session?.socket;
        if (socket && typeof socket.setTimeout === "function") {
          socket.setKeepAlive?.(true, 10000);
          socket.setTimeout(REMOTE_PUBLISH_IDLE_TIMEOUT_MS);
          socket.once("timeout", () => {
            logger.warn("Closing idle remote publisher", {
              sessionId: id,
              streamPath,
              remoteIp: socket.remoteAddress || "",
              idleTimeoutMs: REMOTE_PUBLISH_IDLE_TIMEOUT_MS
            });
            // destroy() is intentional: end() can leave a half-closed WAN
            // socket registered as the active NMS publisher.
            socket.destroy();
          });
        }
        return;
      }

      const verified = verifyHostPublishToken(args?.token, "main");
      if (!verified.ok) {
        this._rejectPublisher(session || id);
      }
    });

    this.nms.on("postPublish", (sessionOrId, legacyStreamPath) => {
      const session = this._getSession(sessionOrId);
      const id = session?.id || sessionOrId;
      const streamPath = session?.streamPath || legacyStreamPath;
      if (streamPath !== "/live/main") return;
      if (this.rejectedPublisherSessions.has(id)) return;
      // RTMP publish negotiation can complete before the publisher sends a
      // codec header or a keyframe. Keep this distinct from a usable stream;
      // getStatus() promotes it to "streaming" only after real H.264 video
      // data has reached the GOP cache.
      this.status = "starting";
      this._emitStatus({ reason: "publish-start" });
    });

    this.nms.on("donePublish", (sessionOrId, legacyStreamPath) => {
      const session = this._getSession(sessionOrId);
      const id = session?.id || sessionOrId;
      const streamPath = session?.streamPath || legacyStreamPath;
      if (id) this.rejectedPublisherSessions.delete(id);
      if (streamPath !== "/live/main") return;
      logger.info("Publisher disconnected", {
        sessionId: id,
        inBytes: Number(session?.inBytes || 0),
        videoCodec: Number(session?.videoCodec || 0),
        videoWidth: Number(session?.videoWidth || 0),
        videoHeight: Number(session?.videoHeight || 0),
        videoFramerate: Number(session?.videoFramerate || 0)
      });
      this.status = "stopped";
      this._resetViewers("publish-stop");
    });

    this.nms.on("prePlay", (sessionOrId, legacyStreamPath, legacyArgs) => {
      this._handlePrePlay(sessionOrId, legacyStreamPath, legacyArgs);
    });

    this.nms.on("postPlay", (sessionOrId, legacyStreamPath) => {
      const session = this._getSession(sessionOrId);
      const id = session?.id || sessionOrId;
      const streamPath = session?.streamPath || legacyStreamPath;
      if (streamPath !== "/live/main") return;
      if (this.rejectedViewerSessions.has(id)) return;
      this._promoteViewer(id);
    });

    this.nms.on("donePlay", (sessionOrId, legacyStreamPath) => {
      const session = this._getSession(sessionOrId);
      const id = session?.id || sessionOrId;
      const streamPath = session?.streamPath || legacyStreamPath;
      if (id) this.rejectedViewerSessions.delete(id);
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

  hasPublisher() {
    try {
      const sessions = MediaContext?.sessions;
      if (!sessions || typeof sessions.values !== "function") return false;
      for (const session of sessions.values()) {
        if (
          session?.streamPath === "/live/main" &&
          session?.isPublisher &&
          !this.rejectedPublisherSessions.has(session.id)
        ) return true;
      }
    } catch (_error) {}
    return false;
  }

  getPublisherMetrics() {
    try {
      const sessions = MediaContext?.sessions;
      if (!sessions || typeof sessions.values !== "function") return null;
      for (const session of sessions.values()) {
        if (
          session?.streamPath !== "/live/main" ||
          !session?.isPublisher ||
          this.rejectedPublisherSessions.has(session.id)
        ) continue;

        const hasVideoHeader = !!session?.broadcast?.flvVideoHeader;
        const cachedVideoPackets = Number(session?.broadcast?.flvGopCache?.size || 0);
        const videoReady = hasVideoHeader && cachedVideoPackets > 0;
        return {
          connected: true,
          video_ready: videoReady,
          in_bytes: Number(session.inBytes || 0),
          codec_id: Number(session.videoCodec || 0),
          width: Number(session.videoWidth || 0),
          height: Number(session.videoHeight || 0),
          framerate: Number(session.videoFramerate || 0),
          has_video_header: hasVideoHeader,
          cached_video_packets: cachedVideoPackets,
          connected_at: session.createTime ? new Date(session.createTime).toISOString() : null
        };
      }
    } catch (_error) {}
    return null;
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
    const publisher = this.getPublisherMetrics();
    const viewerLock = viewerLockService.getStatus({ connected: this.viewerCount > 0 });
    return {
      status: publisher?.video_ready ? "streaming" : publisher?.connected ? "starting" : "stopped",
      publisher_connected: !!publisher?.connected,
      publisher: publisher || null,
      viewer_count: this.viewerCount,
      slot_free: !viewerLock.occupied,
      viewer_lock: viewerLock,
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
