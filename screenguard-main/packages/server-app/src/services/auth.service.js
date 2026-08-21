const jwt = require("jsonwebtoken");
const config = require("../utils/app-config");
const { getModuleLogger } = require("../utils/logger");
const { isClientIpAllowed } = require("./client-access.service");

const logger = getModuleLogger("auth");

class AuthService {
  verifyPlayToken(token, remoteIp = "") {
    if (!token) {
      logger.warn("Play token missing");
      return { ok: false, reason: "MISSING_TOKEN" };
    }
    try {
      const payload = jwt.verify(token, config.get("auth.jwtSecret"));
      const normalizedRemoteIp = String(remoteIp || "").replace("::ffff:", "").replace("::1", "127.0.0.1");
      const normalizedClaimIp = String(payload?.clientIp || "").replace("::ffff:", "").replace("::1", "127.0.0.1");
      if (normalizedClaimIp && normalizedRemoteIp && normalizedClaimIp !== normalizedRemoteIp) {
        logger.warn("Play token ip mismatch", { claimIp: normalizedClaimIp, remoteIp: normalizedRemoteIp });
        return { ok: false, reason: "IP_MISMATCH" };
      }
      const cloudAllowsLicensedClients = config.has("cloud.allowAuthenticatedViewers") &&
        config.get("cloud.allowAuthenticatedViewers") === true;
      if (!cloudAllowsLicensedClients && !isClientIpAllowed(normalizedRemoteIp || normalizedClaimIp)) {
        logger.warn("Play token target ip denied", { remoteIp: normalizedRemoteIp, claimIp: normalizedClaimIp });
        return { ok: false, reason: "TARGET_IP_NOT_ALLOWED" };
      }
      logger.debug("Play token verified", { licenseId: payload.licenseId, role: payload.role });
      return { ok: true, payload };
    } catch (error) {
      logger.warn("Play token invalid", { detail: error.message });
      return { ok: false, reason: "INVALID_CLIENT_TOKEN", detail: error.message };
    }
  }
}

module.exports = new AuthService();
