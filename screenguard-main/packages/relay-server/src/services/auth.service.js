const jwt = require("jsonwebtoken");
const config = require("../utils/app-config");
const { verifyHostPublishToken } = require("../utils/host-token");

class AuthService {
  verifyPublishToken(token, channelId) {
    return verifyHostPublishToken(token, channelId);
  }

  verifyPlayToken(token, channelId) {
    if (!token) return { ok: false, reason: "MISSING_TOKEN" };
    try {
      const payload = jwt.verify(token, config.get("auth.jwtSecret"));
      const channels = Array.isArray(payload.channels) ? payload.channels.map(String) : [];
      if (!channels.includes(String(channelId))) {
        return { ok: false, reason: "CHANNEL_FORBIDDEN" };
      }
      return { ok: true, payload };
    } catch (error) {
      return { ok: false, reason: "INVALID_CLIENT_TOKEN", detail: error.message };
    }
  }
}

module.exports = new AuthService();
