const jwt = require("jsonwebtoken");
const config = require("../utils/app-config");
const { isClientIpAllowed } = require("../services/client-access.service");

function extractBearerToken(req) {
  const authHeader = req.headers.authorization || "";
  if (!authHeader.startsWith("Bearer ")) return null;
  return authHeader.slice("Bearer ".length).trim();
}

function normalizeIp(ip = "") {
  const value = String(ip || "").trim();
  if (!value) return "";
  if (value.startsWith("::ffff:")) return value.slice("::ffff:".length);
  if (value === "::1") return "127.0.0.1";
  return value;
}

function ensureClientIp(req, payload) {
  if (!payload?.clientIp) return true;
  const requestIp = normalizeIp(req.ip);
  return normalizeIp(payload.clientIp) === requestIp && isClientIpAllowed(requestIp);
}

function requireClientAuth(req, res, next) {
  try {
    const token = extractBearerToken(req);
    if (!token) return res.status(401).json({ message: "Unauthorized" });
    req.user = jwt.verify(token, config.get("auth.jwtSecret"));
    if (!ensureClientIp(req, req.user)) {
      return res.status(401).json({ message: "Unauthorized", detail: "IP_MISMATCH" });
    }
    return next();
  } catch (error) {
    return res.status(401).json({ message: "Unauthorized", detail: error.message });
  }
}

function requireAdminAuth(req, res, next) {
  const adminFromHeader = req.headers["x-admin-key"];
  const bearer = extractBearerToken(req);
  const adminSecret = config.get("auth.adminSecret") || "sg-admin-secret-change-in-production";
  if (adminFromHeader === adminSecret || bearer === adminSecret) {
    req.admin = { role: "admin" };
    return next();
  }
  return res.status(401).json({ message: "Admin authorization required" });
}

function requireClientOrAdmin(req, res, next) {
  const adminFromHeader = req.headers["x-admin-key"];
  const bearer = extractBearerToken(req);
  const adminSecret = config.get("auth.adminSecret") || "sg-admin-secret-change-in-production";
  if (adminFromHeader === adminSecret || bearer === adminSecret) {
    req.admin = { role: "admin" };
    return next();
  }
  try {
    if (!bearer) {
      // Write to a raw file so this lands somewhere we can read.
      const logDir = process.env.SG_LOG_DIR || (process.env.SG_DATA_DIR ? require("path").join(process.env.SG_DATA_DIR, "logs", "server") : "");
      const logPath = logDir ? require("path").join(logDir, "auth-debug.log") : "";
      const entry = "[" + new Date().toISOString() + "] UNAUTHORIZED path=" + req.path + " adminHeader=" + JSON.stringify(adminFromHeader) + " adminSecret=" + JSON.stringify(adminSecret) + " configSecret=" + JSON.stringify(config.get("auth.adminSecret")) + "\n";
      if (logPath) try { require("fs").appendFileSync(logPath, entry); } catch (_) {}
      return res.status(401).json({ message: "Unauthorized" });
    }
    req.user = jwt.verify(bearer, config.get("auth.jwtSecret") || "sg-jwt-secret-change-in-production");
    if (!ensureClientIp(req, req.user)) {
      return res.status(401).json({ message: "Unauthorized", detail: "IP_MISMATCH" });
    }
    return next();
  } catch (error) {
    return res.status(401).json({ message: "Unauthorized", detail: error.message });
  }
}

module.exports = {
  requireClientAuth,
  requireAdminAuth,
  requireClientOrAdmin
};
