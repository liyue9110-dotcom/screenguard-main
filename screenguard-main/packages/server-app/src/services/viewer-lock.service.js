const config = require("../utils/app-config");
const { getModuleLogger } = require("../utils/logger");

const logger = getModuleLogger("viewer-lock");

function asPositiveNumber(value) {
  const number = Number(value || 0);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function normalizeOwner(owner = {}) {
  return {
    sessionId: asPositiveNumber(owner.sessionId || owner.authSessionId),
    licenseId: asPositiveNumber(owner.licenseId),
    deviceId: String(owner.deviceId || "").trim() || null
  };
}

class ViewerLockService {
  constructor() {
    this.lock = null;
    this.releaseHandler = null;
  }

  setReleaseHandler(handler) {
    this.releaseHandler = typeof handler === "function" ? handler : null;
  }

  _notifyReleased(lock, reason) {
    if (!lock || !this.releaseHandler) return;
    try {
      this.releaseHandler({ lock, reason });
    } catch (error) {
      logger.warn("Viewer lock release handler failed", { reason, error: error?.message || String(error) });
    }
  }

  getTimeoutMs() {
    const seconds = config.has("viewerLock.timeoutSec")
      ? Number(config.get("viewerLock.timeoutSec"))
      : 45;
    return Math.max(15, Number.isFinite(seconds) ? seconds : 45) * 1000;
  }

  _sameSession(left = {}, right = {}) {
    return !!left.sessionId && left.sessionId === right.sessionId;
  }

  _sameDevice(left = {}, right = {}) {
    return !!left.deviceId && !!right.deviceId &&
      left.deviceId === right.deviceId &&
      !!left.licenseId && left.licenseId === right.licenseId;
  }

  _sameOwner(left = {}, right = {}) {
    return this._sameSession(left, right) || this._sameDevice(left, right);
  }

  _isExpired(now = Date.now()) {
    return !!this.lock && Number(this.lock.expiresAt || 0) <= now;
  }

  cleanupExpired(now = Date.now()) {
    if (!this._isExpired(now)) return null;
    const released = this.lock;
    this.lock = null;
    logger.info("Viewer lock expired", {
      sessionId: released.sessionId,
      licenseId: released.licenseId,
      deviceId: released.deviceId,
      lastHeartbeatAt: new Date(released.lastHeartbeatAt).toISOString()
    });
    this._notifyReleased(released, "viewer-lock-expired");
    return released;
  }

  canAcquire(owner = {}) {
    this.cleanupExpired();
    const normalized = normalizeOwner(owner);
    if (!normalized.sessionId || !normalized.licenseId) return false;
    return !this.lock || this._sameOwner(this.lock, normalized);
  }

  acquire(owner = {}) {
    const now = Date.now();
    this.cleanupExpired(now);
    const normalized = normalizeOwner(owner);
    if (!normalized.sessionId || !normalized.licenseId) {
      return { ok: false, code: "VIEWER_IDENTITY_REQUIRED" };
    }

    if (this.lock && !this._sameOwner(this.lock, normalized)) {
      return {
        ok: false,
        code: "VIEWER_OCCUPIED",
        message: "当前已有其他终端正在观看，请等待该终端退出客户端",
        lock: this.getStatus()
      };
    }

    const replacingSession = !!this.lock && !this._sameSession(this.lock, normalized);
    const acquiredAt = this.lock?.acquiredAt || now;
    this.lock = {
      ...normalized,
      acquiredAt,
      lastHeartbeatAt: now,
      expiresAt: now + this.getTimeoutMs()
    };
    logger.info(replacingSession ? "Viewer lock transferred to renewed session" : "Viewer lock acquired", {
      sessionId: normalized.sessionId,
      licenseId: normalized.licenseId,
      deviceId: normalized.deviceId,
      expiresAt: new Date(this.lock.expiresAt).toISOString()
    });
    return { ok: true, lock: this.getStatus(), replacedSession: replacingSession };
  }

  touch(owner = {}) {
    const now = Date.now();
    this.cleanupExpired(now);
    if (!this.lock) return { ok: true, owned: false };
    const normalized = normalizeOwner(owner);
    if (!this._sameSession(this.lock, normalized)) return { ok: true, owned: false };
    this.lock.lastHeartbeatAt = now;
    this.lock.expiresAt = now + this.getTimeoutMs();
    return { ok: true, owned: true, lock: this.getStatus() };
  }

  release(owner = {}, reason = "viewer-logout") {
    this.cleanupExpired();
    if (!this.lock) return { ok: true, released: false };
    const normalized = normalizeOwner(owner);
    if (!this._sameSession(this.lock, normalized)) return { ok: true, released: false };
    const released = this.lock;
    this.lock = null;
    logger.info("Viewer lock released", {
      reason,
      sessionId: released.sessionId,
      licenseId: released.licenseId,
      deviceId: released.deviceId
    });
    this._notifyReleased(released, reason);
    return { ok: true, released: true };
  }

  forceRelease(reason = "admin-force-release") {
    if (!this.lock) return { ok: true, released: false };
    const released = this.lock;
    this.lock = null;
    logger.warn("Viewer lock force released", {
      reason,
      sessionId: released.sessionId,
      licenseId: released.licenseId,
      deviceId: released.deviceId
    });
    this._notifyReleased(released, reason);
    return { ok: true, released: true };
  }

  isOwner(owner = {}) {
    this.cleanupExpired();
    if (!this.lock) return false;
    return this._sameSession(this.lock, normalizeOwner(owner));
  }

  getStatus(options = {}) {
    this.cleanupExpired();
    if (!this.lock) {
      return {
        occupied: false,
        connected: false,
        acquired_at: null,
        last_heartbeat_at: null,
        expires_at: null
      };
    }
    return {
      occupied: true,
      connected: options.connected === true,
      acquired_at: new Date(this.lock.acquiredAt).toISOString(),
      last_heartbeat_at: new Date(this.lock.lastHeartbeatAt).toISOString(),
      expires_at: new Date(this.lock.expiresAt).toISOString()
    };
  }
}

module.exports = new ViewerLockService();
