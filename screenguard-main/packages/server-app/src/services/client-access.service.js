const fs = require("fs");
const os = require("os");
const path = require("path");

const dataRoot = process.env.SG_DATA_DIR || path.resolve(__dirname, "../../data");
const accessFile = path.join(dataRoot, "client-access.json");
let runtimeState = null;

function normalizeIp(ip = "") {
  const value = String(ip || "").trim();
  if (!value) return "";
  if (value.startsWith("::ffff:")) return value.slice("::ffff:".length);
  if (value === "::1") return "127.0.0.1";
  return value;
}

function parseIpList(value) {
  if (Array.isArray(value)) {
    return Array.from(new Set(value.map(normalizeIp).filter(Boolean)));
  }
  return Array.from(
    new Set(
      String(value || "")
        .split(/[,\n\r，;；\s]+/)
        .map(normalizeIp)
        .filter(Boolean)
    )
  );
}

function readPersistedState() {
  try {
    const raw = fs.readFileSync(accessFile, "utf8");
    const parsed = JSON.parse(raw);
    return {
      allowedIps: parseIpList(parsed.allowedIps),
      updatedAt: parsed.updatedAt || null
    };
  } catch (_error) {
    return { allowedIps: [], updatedAt: null };
  }
}

function writeState(next) {
  fs.mkdirSync(path.dirname(accessFile), { recursive: true });
  fs.writeFileSync(accessFile, `${JSON.stringify(next, null, 2)}\n`, "utf8");
}

function getRuntimeState() {
  if (!runtimeState) {
    const persisted = readPersistedState();
    runtimeState = {
      allowedIps: persisted.allowedIps,
      mode: "permanent",
      updatedAt: persisted.updatedAt
    };
  }
  return runtimeState;
}

function getAccessState() {
  const persisted = readPersistedState();
  const current = getRuntimeState();
  return {
    allowedIps: current.allowedIps,
    persistedAllowedIps: persisted.allowedIps,
    mode: current.mode || "permanent",
    updatedAt: current.updatedAt || null,
    persistedUpdatedAt: persisted.updatedAt || null
  };
}

function updateAccessState(input) {
  const persist = input?.persist !== false;
  const next = {
    allowedIps: parseIpList(input?.allowedIps),
    mode: persist ? "permanent" : "temporary",
    updatedAt: new Date().toISOString()
  };
  runtimeState = next;
  if (persist) {
    writeState({
      allowedIps: next.allowedIps,
      updatedAt: next.updatedAt
    });
  }
  return getAccessState();
}

function isClientIpAllowed(ip) {
  const normalized = normalizeIp(ip);
  const { allowedIps } = getRuntimeState();
  if (!allowedIps.length) return true;
  return allowedIps.includes(normalized);
}

function getLocalIpv4List() {
  const entries = Object.values(os.networkInterfaces()).flat().filter(Boolean);
  return entries
    .filter((item) => item.family === "IPv4" && !item.internal)
    .map((item) => item.address);
}

module.exports = {
  normalizeIp,
  parseIpList,
  getAccessState,
  updateAccessState,
  isClientIpAllowed,
  getLocalIpv4List
};
