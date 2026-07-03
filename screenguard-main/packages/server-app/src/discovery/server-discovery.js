const dgram = require("dgram");
const { getLocalIpv4List, isClientIpAllowed, normalizeIp } = require("../services/client-access.service");

const DISCOVERY_PORT = 39200;
const DISCOVERY_REQUEST = "SCREEN_GUARD_DISCOVER_V1";

function startDiscoveryServer({ apiPort, httpFlvPort }) {
  const socket = dgram.createSocket("udp4");

  socket.on("message", (message, remote) => {
    if (String(message) !== DISCOVERY_REQUEST) return;

    const remoteIp = normalizeIp(remote.address);
    const allowed = isClientIpAllowed(remoteIp);
    const payload = {
      type: "SCREEN_GUARD_SERVER_V1",
      allowed,
      apiPort,
      httpFlvPort,
      serverIps: getLocalIpv4List()
    };
    const buffer = Buffer.from(JSON.stringify(payload));
    socket.send(buffer, remote.port, remote.address);
  });

  socket.on("error", (error) => {
    console.warn("[server-discovery] udp error:", error.message);
  });

  socket.bind(DISCOVERY_PORT, "0.0.0.0", () => {
    socket.setBroadcast(true);
  });

  return {
    close: () => socket.close()
  };
}

module.exports = {
  DISCOVERY_PORT,
  DISCOVERY_REQUEST,
  startDiscoveryServer
};
