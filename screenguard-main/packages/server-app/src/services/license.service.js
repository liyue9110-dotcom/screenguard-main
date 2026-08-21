const jwt = require("jsonwebtoken");
const { Op } = require("sequelize");
const config = require("../utils/app-config");
const { License, SessionLog, Customer } = require("../models");
const { getModuleLogger } = require("../utils/logger");
const { isClientIpAllowed } = require("./client-access.service");

const logger = getModuleLogger("license");

const RENEW_DAYS = {
  monthly: 30,
  quarterly: 90,
  yearly: 365
};

function getHeartbeatTimeoutMs() {
  return Number(config.get("auth.heartbeatTimeoutSec") || 90) * 1000;
}

function getActiveSessionCutoff() {
  // Return an ISO-8601 string with millisecond precision. The DB column is
  // stored as a STRING so lexicographic comparison matches chronological
  // comparison and ms precision is preserved (DATE columns on SQLite round
  // to whole seconds, which caused false-positive stale cleanup).
  return new Date(Date.now() - getHeartbeatTimeoutMs()).toISOString();
}

function nowIso() {
  return new Date().toISOString();
}

function toISODate(dateLike) {
  return new Date(dateLike).toISOString().slice(0, 10);
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function computeRemindLevel(daysRemaining) {
  if (daysRemaining <= 0) return "expired";
  if (daysRemaining <= 3) return "critical";
  if (daysRemaining <= 7) return "urgent";
  if (daysRemaining <= 14) return "warning";
  if (daysRemaining <= 30) return "info";
  return "none";
}

function randomBlock() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 4; i += 1) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

function normalizeIp(ip = "") {
  const value = String(ip || "").trim();
  if (!value) return "";
  if (value.startsWith("::ffff:")) return value.slice("::ffff:".length);
  if (value === "::1") return "127.0.0.1";
  return value;
}

class LicenseService {
  async generateLicenseKey() {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const key = `SG-${randomBlock()}-${randomBlock()}-${randomBlock()}`;
      const exists = await License.findOne({ where: { license_key: key } });
      if (!exists) return key;
      logger.warn("License key collision detected", { attempt: attempt + 1 });
    }
    logger.error("License key generation failed after retries");
    throw new Error("LICENSE_KEY_GENERATION_FAILED");
  }

  async loginWithLicense({ licenseKey, deviceId, ipAddress, deviceInfo }) {
    const normalizedIp = normalizeIp(ipAddress);
    const keyPrefix = String(licenseKey || "").slice(0, 7);
    const license = await License.findOne({
      where: { license_key: licenseKey },
      include: [{ model: Customer }]
    });

    if (!license) {
      logger.error("License login failed: invalid key", { keyPrefix, ipAddress, deviceId });
      return { ok: false, code: "INVALID_KEY" };
    }
    if (license.status !== "active") {
      logger.warn("License login failed: inactive", {
        licenseId: license.id,
        status: license.status,
        ipAddress
      });
      return { ok: false, code: "LICENSE_INACTIVE", status: license.status };
    }

    if (license.allowed_ip && normalizeIp(license.allowed_ip) !== normalizedIp) {
      logger.warn("License login failed: ip not allowed", {
        licenseId: license.id,
        allowedIp: license.allowed_ip,
        incomingIp: normalizedIp
      });
      return { ok: false, code: "IP_NOT_ALLOWED", allowed_ip: license.allowed_ip };
    }

    const cloudAllowsLicensedClients = config.has("cloud.allowAuthenticatedViewers") &&
      config.get("cloud.allowAuthenticatedViewers") === true;
    if (!cloudAllowsLicensedClients && !isClientIpAllowed(normalizedIp)) {
      logger.warn("License login failed: client ip not in server target list", {
        licenseId: license.id,
        incomingIp: normalizedIp
      });
      return { ok: false, code: "TARGET_IP_NOT_ALLOWED" };
    }

    const endDateISO = toISODate(license.end_date);
    if (endDateISO < todayISO()) {
      await license.update({ status: "expired" });
      logger.warn("License login failed: expired", { licenseId: license.id, endDateISO });
      return { ok: false, code: "LICENSE_EXPIRED", end_date: endDateISO };
    }

    if (!deviceId) {
      logger.warn("License login failed: device id missing", { licenseId: license.id, ipAddress });
      return { ok: false, code: "DEVICE_ID_REQUIRED" };
    }

    // Clean up stale sessions (logout_time IS NULL but heartbeat is too old)
    // so they don't block fresh logins.
    const cutoff = getActiveSessionCutoff();
    const staleSessions = await SessionLog.findAll({
      where: {
        license_id: license.id,
        logout_time: { [Op.is]: null },
        [Op.or]: [
          { last_heartbeat_at: { [Op.lt]: cutoff } },
          // No heartbeat recorded yet (login_time older than the cutoff)
          {
            last_heartbeat_at: { [Op.is]: null },
            login_time: { [Op.lt]: cutoff }
          },
          // Legacy sessions from before device_id was added: treat any active
          // session with NULL device_id as stale so the new model can take over.
          { device_id: { [Op.is]: null } }
        ]
      }
    });
    if (staleSessions.length) {
      const logoutAt = new Date();
      for (const stale of staleSessions) {
        const totalDuration = Math.max(0, Math.floor((logoutAt - new Date(stale.login_time)) / 1000));
        await stale.update({
          logout_time: logoutAt,
          total_duration: totalDuration
        });
      }
      logger.info("Closed stale sessions before login", {
        licenseId: license.id,
        count: staleSessions.length
      });
    }

    // Active session check: another device currently online with this license.
    const activeSessions = await SessionLog.findAll({
      where: {
        license_id: license.id,
        logout_time: { [Op.is]: null },
        last_heartbeat_at: { [Op.gt]: cutoff }
      },
      order: [["login_time", "DESC"]]
    });

    const sameDeviceSession = activeSessions.find(
      (s) => s.device_id && s.device_id === deviceId
    );
    const otherDeviceSession = activeSessions.find(
      (s) => !s.device_id || s.device_id !== deviceId
    );

    if (!sameDeviceSession && otherDeviceSession) {
      logger.warn("License login denied: another device is online", {
        licenseId: license.id,
        activeDeviceId: otherDeviceSession.device_id,
        incomingDeviceId: deviceId
      });
      return {
        ok: false,
        code: "SESSION_ACTIVE_ON_OTHER_DEVICE",
        message: "已在其他设备登录中，请先退出原设备后再试"
      };
    }

    // Track soft device id (informational, not enforced). Keep last successful login.
    if (!license.device_id || license.device_id !== deviceId) {
      await license.update({ device_id: deviceId });
      logger.info("License device refreshed", { licenseId: license.id, deviceId });
    }

    // Close any leftover active sessions for this same device before issuing a fresh token.
    if (activeSessions.length) {
      const logoutAt = new Date();
      for (const active of activeSessions) {
        const totalDuration = Math.max(0, Math.floor((logoutAt - new Date(active.login_time)) / 1000));
        await active.update({ logout_time: logoutAt, total_duration: totalDuration });
      }
      logger.info("Closed prior active sessions on login", {
        licenseId: license.id,
        count: activeSessions.length
      });
    }

    const daysRemaining = Math.ceil(
      (new Date(`${endDateISO}T23:59:59+08:00`) - new Date()) / (24 * 60 * 60 * 1000)
    );

    const remindLevel = computeRemindLevel(daysRemaining);
    if (daysRemaining <= 0) {
      logger.warn("License login failed: days remaining <= 0", {
        licenseId: license.id,
        endDateISO
      });
      return { ok: false, code: "LICENSE_EXPIRED", end_date: endDateISO };
    }

    // Create a new session row with the device id and a fresh heartbeat.
    const now = new Date();
    const session = await SessionLog.create({
      license_id: license.id,
      login_time: now,
      ip_address: normalizedIp,
      device_info: deviceInfo || null,
      device_id: deviceId,
      last_heartbeat_at: nowIso()
    });

    const token = jwt.sign(
      {
        role: "client",
        licenseId: license.id,
        customerId: license.customer_id,
        licenseKey: license.license_key,
        clientIp: normalizedIp,
        sessionId: session.id,
        deviceId
      },
      config.get("auth.jwtSecret"),
      { expiresIn: config.get("auth.tokenExpiry") }
    );

    logger.info("License login success", {
      licenseId: license.id,
      customerId: license.customer_id,
      daysRemaining,
      remindLevel,
      ipAddress: normalizedIp,
      sessionId: session.id,
      deviceId
    });

    return {
      ok: true,
      token,
      license_type: license.license_type,
      end_date: endDateISO,
      days_remaining: daysRemaining,
      remind_level: remindLevel,
      session_id: session.id,
      customer: license.Customer
        ? {
            id: license.Customer.id,
            name: license.Customer.name,
            company: license.Customer.company
          }
        : null,
      context: {
        licenseId: license.id,
        ipAddress,
        deviceInfo
      }
    };
  }

  async touchSession(sessionId) {
    if (!sessionId) return { ok: false, code: "SESSION_NOT_FOUND" };
    const session = await SessionLog.findByPk(sessionId);
    if (!session) return { ok: false, code: "SESSION_NOT_FOUND" };
    if (session.logout_time) return { ok: false, code: "SESSION_CLOSED" };
    await session.update({ last_heartbeat_at: nowIso() });
    return { ok: true };
  }

  async validateActiveSession(sessionId, licenseId) {
    if (!sessionId || !licenseId) return { ok: false, code: "SESSION_NOT_FOUND" };
    const session = await SessionLog.findOne({
      where: {
        id: sessionId,
        license_id: licenseId,
        logout_time: { [Op.is]: null }
      }
    });
    if (!session) return { ok: false, code: "SESSION_CLOSED" };
    const heartbeat = session.last_heartbeat_at || session.login_time;
    const heartbeatMs = heartbeat ? new Date(heartbeat).getTime() : 0;
    if (!heartbeatMs || heartbeatMs <= Date.now() - getHeartbeatTimeoutMs()) {
      return { ok: false, code: "SESSION_STALE" };
    }
    return { ok: true, session };
  }

  async closeSession(sessionId) {
    if (!sessionId) return { ok: false, code: "SESSION_NOT_FOUND" };
    const session = await SessionLog.findByPk(sessionId);
    if (!session) return { ok: false, code: "SESSION_NOT_FOUND" };
    if (session.logout_time) return { ok: true, alreadyClosed: true };
    const logoutAt = new Date();
    const totalDuration = Math.max(0, Math.floor((logoutAt - new Date(session.login_time)) / 1000));
    await session.update({ logout_time: logoutAt, total_duration: totalDuration });
    logger.userAction("session_logout", {
      licenseId: session.license_id,
      sessionId
    });
    return { ok: true };
  }

  async cleanupStaleSessions() {
    const cutoff = getActiveSessionCutoff();
    const stale = await SessionLog.findAll({
      where: {
        logout_time: { [Op.is]: null },
        [Op.or]: [
          { last_heartbeat_at: { [Op.lt]: cutoff } },
          {
            last_heartbeat_at: { [Op.is]: null },
            login_time: { [Op.lt]: cutoff }
          },
          // Legacy sessions from before device_id was added.
          { device_id: { [Op.is]: null } }
        ]
      }
    });
    if (!stale.length) return 0;
    const logoutAt = new Date();
    for (const session of stale) {
      const totalDuration = Math.max(0, Math.floor((logoutAt - new Date(session.login_time)) / 1000));
      await session.update({ logout_time: logoutAt, total_duration: totalDuration });
    }
    logger.info("Heartbeat cleanup closed stale sessions", { count: stale.length });
    return stale.length;
  }

  async verifyDeviceBinding(licenseId, deviceId) {
    const license = await License.findByPk(licenseId);
    if (!license) {
      logger.warn("Verify device failed: license not found", { licenseId });
      return { ok: false, code: "LICENSE_NOT_FOUND" };
    }
    if (!deviceId) {
      logger.warn("Verify device failed: missing device id", { licenseId });
      return { ok: false, code: "DEVICE_ID_REQUIRED" };
    }

    if (!license.device_id) {
      await license.update({ device_id: deviceId });
      logger.info("Device binding created on verify", { licenseId, deviceId });
      return { ok: true, bound: true };
    }

    if (license.device_id !== deviceId) {
      logger.warn("Verify device failed: mismatch", {
        licenseId,
        currentDeviceId: license.device_id,
        incomingDeviceId: deviceId
      });
      return { ok: false, code: "DEVICE_MISMATCH" };
    }
    logger.debug("Device binding verified", { licenseId, deviceId });
    return { ok: true, bound: false };
  }

  async getLicenseForRefresh(licenseId) {
    const license = await License.findByPk(licenseId);
    if (!license) {
      logger.warn("Refresh denied: license not found", { licenseId });
      return { ok: false, code: "LICENSE_NOT_FOUND" };
    }
    if (license.status !== "active") {
      logger.warn("Refresh denied: inactive license", { licenseId, status: license.status });
      return { ok: false, code: "LICENSE_INACTIVE", status: license.status };
    }

    const endDateISO = toISODate(license.end_date);
    if (endDateISO < todayISO()) {
      await license.update({ status: "expired" });
      logger.warn("Refresh denied: expired", { licenseId, endDateISO });
      return { ok: false, code: "LICENSE_EXPIRED", end_date: endDateISO };
    }

    logger.debug("Refresh check success", { licenseId });
    return { ok: true, license };
  }

  async renewLicense(licenseId, type) {
    const days = RENEW_DAYS[type];
    if (!days) throw new Error("INVALID_RENEW_TYPE");
    const license = await License.findByPk(licenseId);
    if (!license) throw new Error("LICENSE_NOT_FOUND");

    const baseDate = new Date(license.end_date);
    const nextDate = new Date(baseDate.getTime() + days * 24 * 60 * 60 * 1000);
    await license.update({
      license_type: type,
      end_date: toISODate(nextDate),
      status: "active"
    });
    logger.userAction("license_renewed", { licenseId: license.id, type, endDate: toISODate(nextDate) });
    return license;
  }

  async revokeLicense(licenseId) {
    const license = await License.findByPk(licenseId);
    if (!license) throw new Error("LICENSE_NOT_FOUND");
    await license.update({ status: "revoked" });
    logger.userAction("license_revoked", { licenseId: license.id });
    return license;
  }

  async resetDeviceBinding(licenseId) {
    const license = await License.findByPk(licenseId);
    if (!license) throw new Error("LICENSE_NOT_FOUND");
    await license.update({ device_id: null });

    // Also close any active sessions for this license so the slot becomes
    // immediately available to a new device.
    const logoutAt = new Date();
    const sessions = await SessionLog.findAll({
      where: {
        license_id: license.id,
        logout_time: { [Op.is]: null }
      }
    });
    for (const session of sessions) {
      const totalDuration = Math.max(0, Math.floor((logoutAt - new Date(session.login_time)) / 1000));
      await session.update({ logout_time: logoutAt, total_duration: totalDuration });
    }

    logger.userAction("license_device_reset", {
      licenseId: license.id,
      closedSessions: sessions.length
    });
    return license;
  }
}

module.exports = new LicenseService();
