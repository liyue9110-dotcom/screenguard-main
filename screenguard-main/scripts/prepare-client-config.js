const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const sourcePath = path.join(root, "config", "default.json");
const targetPath = path.join(root, "packages", "client-app", "build", "client-default.json");

function normalizeHost(value) {
  return String(value || "").trim() || "127.0.0.1";
}

const config = JSON.parse(fs.readFileSync(sourcePath, "utf8"));
config.client = {
  ...(config.client || {}),
  serverHost: normalizeHost(process.env.SG_CLIENT_SERVER_HOST || config.client?.serverHost)
};

fs.mkdirSync(path.dirname(targetPath), { recursive: true });
fs.writeFileSync(targetPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");

console.log(`client config prepared: ${targetPath}`);
console.log(`client server host: ${config.client.serverHost}`);
