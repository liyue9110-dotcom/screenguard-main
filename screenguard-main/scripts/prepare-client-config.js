const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const sourcePath = path.join(root, "config", "default.json");
const localPath = path.join(root, "config", "local.json");
const targetPath = path.join(root, "packages", "client-app", "build", "client-default.json");

function normalizeHost(value) {
  return String(value || "").trim() || "127.0.0.1";
}

function normalizePort(value, fallback) {
  const parsed = Number.parseInt(String(value || ""), 10);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 65535 ? parsed : fallback;
}

const defaults = JSON.parse(fs.readFileSync(sourcePath, "utf8"));
const local = fs.existsSync(localPath) ? JSON.parse(fs.readFileSync(localPath, "utf8")) : {};
const config = {
  ...defaults,
  ...local,
  server: { ...(defaults.server || {}), ...(local.server || {}) },
  client: { ...(defaults.client || {}), ...(local.client || {}) },
  cloud: { ...(defaults.cloud || {}), ...(local.cloud || {}) },
  streaming: { ...(defaults.streaming || {}), ...(local.streaming || {}) }
};
// The Windows server app listens on the LAN ports from config/default.json
// (3000/1935/8000), while the public cloud relay intentionally exposes a
// separate port set. A client installer must always embed the cloud ports;
// copying the server section unchanged makes login hit :3000 and can surface
// an unrelated gateway's 502 response before the request reaches ScreenGuard.
config.server = {
  ...(config.server || {}),
  apiPort: normalizePort(process.env.SG_CLIENT_API_PORT, 13000),
  rtmpPort: normalizePort(process.env.SG_CLIENT_RTMP_PORT, 11935),
  httpFlvPort: normalizePort(process.env.SG_CLIENT_FLV_PORT, 18000)
};
config.client = {
  ...(config.client || {}),
  serverHost: normalizeHost(process.env.SG_CLIENT_SERVER_HOST || config.client?.serverHost)
};

fs.mkdirSync(path.dirname(targetPath), { recursive: true });
fs.writeFileSync(targetPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");

console.log(`client config prepared: ${targetPath}`);
console.log(`client server host: ${config.client.serverHost}`);
console.log(`client cloud ports: api=${config.server.apiPort}, rtmp=${config.server.rtmpPort}, flv=${config.server.httpFlvPort}`);
