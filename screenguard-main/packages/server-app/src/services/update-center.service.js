const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const SUPPORTED_APPS = new Set(["client", "server"]);
const SUPPORTED_CHANNELS = new Set(["stable", "test"]);
const dataRoot = process.env.SG_DATA_DIR || path.resolve(__dirname, "../../data");
const updateRoot = path.join(dataRoot, "updates");
const manifestPath = path.join(updateRoot, "manifest.json");
const signingKeyPath = process.env.SG_UPDATE_SIGNING_PRIVATE_KEY_PATH ||
  path.join(updateRoot, "signing-private.pem");

function ensureRoot() {
  fs.mkdirSync(updateRoot, { recursive: true });
}

function normalizeApp(value) {
  const result = String(value || "").trim().toLowerCase();
  if (!SUPPORTED_APPS.has(result)) throw new Error("INVALID_UPDATE_APP");
  return result;
}

function normalizeChannel(value) {
  const result = String(value || "stable").trim().toLowerCase();
  if (!SUPPORTED_CHANNELS.has(result)) throw new Error("INVALID_UPDATE_CHANNEL");
  return result;
}

function normalizeVersion(value) {
  const result = String(value || "").trim().replace(/^v/i, "");
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(result)) {
    throw new Error("INVALID_UPDATE_VERSION");
  }
  return result;
}

function versionParts(value) {
  const normalized = String(value || "0.0.0").replace(/^v/i, "");
  const [core, prerelease = ""] = normalized.split("-", 2);
  return {
    numbers: core.split(".").map((part) => Number.parseInt(part, 10) || 0),
    prerelease
  };
}

function compareVersions(left, right) {
  const a = versionParts(left);
  const b = versionParts(right);
  const length = Math.max(a.numbers.length, b.numbers.length, 3);
  for (let index = 0; index < length; index += 1) {
    const diff = (a.numbers[index] || 0) - (b.numbers[index] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  if (a.prerelease === b.prerelease) return 0;
  if (!a.prerelease) return 1;
  if (!b.prerelease) return -1;
  return a.prerelease.localeCompare(b.prerelease, "en", { numeric: true });
}

function emptyManifest() {
  return { schemaVersion: 1, releases: {} };
}

function readManifest() {
  ensureRoot();
  if (!fs.existsSync(manifestPath)) return emptyManifest();
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    if (!parsed || typeof parsed !== "object") return emptyManifest();
    return {
      schemaVersion: 1,
      releases: parsed.releases && typeof parsed.releases === "object" ? parsed.releases : {}
    };
  } catch (_error) {
    return emptyManifest();
  }
}

function writeManifest(manifest) {
  ensureRoot();
  const temporaryPath = `${manifestPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  fs.renameSync(temporaryPath, manifestPath);
}

function releaseKey(appName, channel) {
  return `${appName}:${channel}`;
}

function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const input = fs.createReadStream(filePath);
    input.on("error", reject);
    input.on("data", (chunk) => hash.update(chunk));
    input.on("end", () => resolve(hash.digest("hex")));
  });
}

function releaseSignaturePayload(release) {
  return JSON.stringify({
    app: release.app,
    channel: release.channel,
    version: release.version,
    releaseNotes: release.releaseNotes || "",
    mandatory: release.mandatory === true,
    minVersion: release.minVersion || null,
    publishedAt: release.publishedAt,
    size: Number(release.size || 0),
    sha256: String(release.sha256 || "").toLowerCase(),
    fileName: release.fileName
  });
}

function loadSigningPrivateKey() {
  const fromEnvironment = String(process.env.SG_UPDATE_SIGNING_PRIVATE_KEY || "").trim();
  if (fromEnvironment) return fromEnvironment.replace(/\\n/g, "\n");
  if (fs.existsSync(signingKeyPath)) return fs.readFileSync(signingKeyPath, "utf8");
  throw new Error("UPDATE_SIGNING_KEY_NOT_CONFIGURED");
}

function signRelease(release) {
  return crypto.sign(
    null,
    Buffer.from(releaseSignaturePayload(release), "utf8"),
    loadSigningPrivateKey()
  ).toString("base64");
}

function sanitizeFileName(originalName, appName, version) {
  const ext = path.extname(String(originalName || "")).toLowerCase();
  if (ext !== ".exe") throw new Error("ONLY_WINDOWS_INSTALLER_ALLOWED");
  return `ScreenGuard-${appName}-Setup-${version}-${Date.now()}.exe`;
}

function resolveReleaseFile(release) {
  const appName = normalizeApp(release?.app);
  const channel = normalizeChannel(release?.channel);
  const fileName = path.basename(String(release?.fileName || ""));
  if (!fileName || fileName !== release?.fileName) throw new Error("INVALID_UPDATE_FILE");
  const directory = path.join(updateRoot, "files", appName, channel);
  const filePath = path.join(directory, fileName);
  if (!filePath.startsWith(`${directory}${path.sep}`)) throw new Error("INVALID_UPDATE_FILE");
  return filePath;
}

function toPublicRelease(release, apiBase = "") {
  if (!release) return null;
  const base = String(apiBase || "").replace(/\/+$/, "");
  const encodedFile = encodeURIComponent(release.fileName);
  const relativeUrl = `/api/updates/download/${release.app}/${release.channel}/${encodedFile}`;
  return {
    app: release.app,
    channel: release.channel,
    version: release.version,
    releaseNotes: release.releaseNotes || "",
    mandatory: release.mandatory === true,
    minVersion: release.minVersion || null,
    publishedAt: release.publishedAt,
    size: Number(release.size || 0),
    sha256: release.sha256,
    signature: release.signature,
    fileName: release.fileName,
    downloadUrl: base ? `${base}${relativeUrl}` : relativeUrl
  };
}

function getRelease(appValue, channelValue) {
  const appName = normalizeApp(appValue);
  const channel = normalizeChannel(channelValue);
  return readManifest().releases[releaseKey(appName, channel)] || null;
}

function listReleases(apiBase = "") {
  const releases = Object.values(readManifest().releases)
    .map((release) => toPublicRelease(release, apiBase))
    .sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)));
  return { schemaVersion: 1, releases };
}

function checkForUpdate({ app: appValue, channel: channelValue, currentVersion, apiBase }) {
  const appName = normalizeApp(appValue);
  const channel = normalizeChannel(channelValue);
  const current = normalizeVersion(currentVersion || "0.0.0");
  const release = getRelease(appName, channel);
  const updateAvailable = !!release && compareVersions(release.version, current) > 0;
  return {
    ok: true,
    app: appName,
    channel,
    currentVersion: current,
    updateAvailable,
    release: updateAvailable ? toPublicRelease(release, apiBase) : null,
    latestVersion: release?.version || current
  };
}

async function publishRelease({ fields = {}, file }) {
  if (!file?.path) throw new Error("UPDATE_INSTALLER_REQUIRED");
  const appName = normalizeApp(fields.app);
  const channel = normalizeChannel(fields.channel);
  const version = normalizeVersion(fields.version);
  const minVersion = String(fields.minVersion || "").trim()
    ? normalizeVersion(fields.minVersion)
    : null;
  const fileName = sanitizeFileName(file.originalname, appName, version);
  const destinationDir = path.join(updateRoot, "files", appName, channel);
  fs.mkdirSync(destinationDir, { recursive: true });
  const destinationPath = path.join(destinationDir, fileName);
  fs.copyFileSync(file.path, destinationPath);

  try {
    const stat = fs.statSync(destinationPath);
    const release = {
      app: appName,
      channel,
      version,
      releaseNotes: String(fields.releaseNotes || "").trim().slice(0, 10000),
      mandatory: ["true", "1", "yes", "on"].includes(String(fields.mandatory || "").toLowerCase()),
      minVersion,
      publishedAt: new Date().toISOString(),
      size: stat.size,
      sha256: await sha256File(destinationPath),
      fileName
    };
    release.signature = signRelease(release);
    const manifest = readManifest();
    const key = releaseKey(appName, channel);
    const previous = manifest.releases[key] || null;
    manifest.releases[key] = release;
    writeManifest(manifest);

    if (previous?.fileName && previous.fileName !== fileName) {
      try { fs.unlinkSync(resolveReleaseFile(previous)); } catch (_error) {}
    }
    return toPublicRelease(release);
  } catch (error) {
    try { fs.unlinkSync(destinationPath); } catch (_cleanupError) {}
    throw error;
  } finally {
    try { fs.unlinkSync(file.path); } catch (_cleanupError) {}
  }
}

function unpublishRelease(appValue, channelValue) {
  const appName = normalizeApp(appValue);
  const channel = normalizeChannel(channelValue);
  const manifest = readManifest();
  const key = releaseKey(appName, channel);
  const previous = manifest.releases[key] || null;
  if (!previous) return { ok: true, removed: false };
  delete manifest.releases[key];
  writeManifest(manifest);
  try { fs.unlinkSync(resolveReleaseFile(previous)); } catch (_error) {}
  return { ok: true, removed: true };
}

module.exports = {
  updateRoot,
  compareVersions,
  checkForUpdate,
  getRelease,
  listReleases,
  publishRelease,
  releaseSignaturePayload,
  resolveReleaseFile,
  unpublishRelease
};
