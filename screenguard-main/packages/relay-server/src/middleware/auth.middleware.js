const jwt = require("jsonwebtoken");
const config = require("../utils/app-config");

function extractBearerToken(req) {
  const authHeader = req.headers.authorization || "";
  if (!authHeader.startsWith("Bearer ")) return null;
  return authHeader.slice("Bearer ".length).trim();
}

function requireClientAuth(req, res, next) {
  try {
    const token = extractBearerToken(req);
    if (!token) return res.status(401).json({ message: "Unauthorized" });
    const payload = jwt.verify(token, config.get("auth.jwtSecret"));
    req.user = payload;
    return next();
  } catch (error) {
    return res.status(401).json({ message: "Unauthorized", detail: error.message });
  }
}

function requireAdminAuth(req, res, next) {
  const adminFromHeader = req.headers["x-admin-key"];
  const bearer = extractBearerToken(req);
  const adminSecret = config.get("auth.adminSecret");

  if (adminFromHeader === adminSecret || bearer === adminSecret) {
    req.admin = { role: "admin" };
    return next();
  }

  return res.status(401).json({ message: "Admin authorization required" });
}

function requireClientOrAdmin(req, res, next) {
  const adminFromHeader = req.headers["x-admin-key"];
  const bearer = extractBearerToken(req);
  const adminSecret = config.get("auth.adminSecret");

  if (adminFromHeader === adminSecret || bearer === adminSecret) {
    req.admin = { role: "admin" };
    return next();
  }

  try {
    if (!bearer) return res.status(401).json({ message: "Unauthorized" });
    const payload = jwt.verify(bearer, config.get("auth.jwtSecret"));
    req.user = payload;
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
