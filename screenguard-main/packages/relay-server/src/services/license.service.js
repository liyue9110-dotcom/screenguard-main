const jwt = require("jsonwebtoken");
const { Op } = require("sequelize");
const config = require("../utils/app-config");
const { License, SessionLog, Customer } = require("../models");

const RENEW_DAYS = {
  monthly: 30,
  quarterly: 90,
  yearly: 365
};

function toISODate(dateLike) {
  const date = new Date(dateLike);
  return date.toISOString().slice(0, 10);
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function parseChannels(channels) {
  if (Array.isArray(channels)) return channels;
  if (typeof channels === "string") {
    try {
      const parsed = JSON.parse(channels);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_error) {
      return [];
    }
  }
  return [];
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
  for (let i = 0; i < 4; i += 1) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

class LicenseService {
  async generateLicenseKey() {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const key = `SG-${randomBlock()}-${randomBlock()}-${randomBlock()}`;
      const exists = await License.findOne({ where: { license_key: key } });
      if (!exists) return key;
    }
    throw new Error("LICENSE_KEY_GENERATION_FAILED");
  }

  async loginWithLicense({ licenseKey, deviceId, ipAddress, deviceInfo }) {
    const license = await License.findOne({
      where: { license_key: licenseKey },
      include: [{ model: Customer }]
    });

    if (!license) {
      return { ok: false, code: "INVALID_KEY" };
    }

    if (license.status !== "active") {
      return { ok: false, code: "LICENSE_INACTIVE", status: license.status };
    }

    const endDateISO = toISODate(license.end_date);
    const today = todayISO();
    if (endDateISO < today) {
      await license.update({ status: "expired" });
      return { ok: false, code: "LICENSE_EXPIRED", end_date: endDateISO };
    }

    if (!deviceId) {
      return { ok: false, code: "DEVICE_ID_REQUIRED" };
    }

    if (!license.device_id) {
      await license.update({ device_id: deviceId });
    } else if (license.device_id !== deviceId) {
      return { ok: false, code: "DEVICE_MISMATCH" };
    }

    const activeSessions = await SessionLog.count({
      where: {
        license_id: license.id,
        logout_time: { [Op.is]: null }
      }
    });

    if (activeSessions >= license.max_concurrent) {
      return { ok: false, code: "MAX_CONCURRENT" };
    }

    const daysRemaining = Math.ceil(
      (new Date(`${endDateISO}T23:59:59+08:00`) - new Date()) / (24 * 60 * 60 * 1000)
    );

    const remindLevel = computeRemindLevel(daysRemaining);
    if (daysRemaining <= 0) {
      return { ok: false, code: "LICENSE_EXPIRED", end_date: endDateISO };
    }

    const channels = parseChannels(license.channels);
    const token = jwt.sign(
      {
        licenseId: license.id,
        customerId: license.customer_id,
        licenseKey: license.license_key,
        channels,
        role: "client"
      },
      config.get("auth.jwtSecret"),
      { expiresIn: config.get("auth.tokenExpiry") }
    );

    return {
      ok: true,
      token,
      channels,
      license_type: license.license_type,
      end_date: endDateISO,
      days_remaining: daysRemaining,
      remind_level: remindLevel,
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

  async verifyDeviceBinding(licenseId, deviceId) {
    const license = await License.findByPk(licenseId);
    if (!license) return { ok: false, code: "LICENSE_NOT_FOUND" };
    if (!deviceId) return { ok: false, code: "DEVICE_ID_REQUIRED" };

    if (!license.device_id) {
      await license.update({ device_id: deviceId });
      return { ok: true, bound: true };
    }

    if (license.device_id !== deviceId) {
      return { ok: false, code: "DEVICE_MISMATCH" };
    }

    return { ok: true, bound: false };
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

    return license;
  }

  async revokeLicense(licenseId) {
    const license = await License.findByPk(licenseId);
    if (!license) throw new Error("LICENSE_NOT_FOUND");
    await license.update({ status: "revoked" });
    return license;
  }

  async getUsage(licenseId) {
    const sessions = await SessionLog.findAll({
      where: { license_id: licenseId },
      order: [["login_time", "DESC"]]
    });

    const totalDuration = sessions.reduce((sum, item) => sum + (item.total_duration || 0), 0);
    return {
      total_sessions: sessions.length,
      total_duration: totalDuration,
      last_session_at: sessions[0] ? sessions[0].login_time : null
    };
  }
}

module.exports = new LicenseService();
