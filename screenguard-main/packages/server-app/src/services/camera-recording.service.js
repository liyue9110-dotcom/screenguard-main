const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function getUploadRoot() {
  return process.env.SG_DATA_DIR
    ? path.join(process.env.SG_DATA_DIR, "uploads")
    : path.resolve(__dirname, "../../uploads");
}

function dateFolderName(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getRecordingRoot() {
  return path.join(getUploadRoot(), "camera-recordings");
}

function getManifestPath() {
  return path.join(getRecordingRoot(), "recordings.json");
}

function ensureRoot() {
  fs.mkdirSync(getRecordingRoot(), { recursive: true });
}

function toPublicPath(value = "") {
  if (!value) return value;
  const normalized = value.replace(/\\/g, "/");
  const marker = "/uploads/";
  const idx = normalized.lastIndexOf(marker);
  if (idx >= 0) return normalized.slice(idx);
  return normalized;
}

function toPublicRecord(record) {
  if (!record) return record;
  const { file_path: _filePath, ...publicRecord } = record;
  return {
    ...publicRecord,
    file_url: toPublicPath(record.file_url)
  };
}

function readManifest() {
  ensureRoot();
  const manifestPath = getManifestPath();
  if (!fs.existsSync(manifestPath)) return { recordings: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    return parsed && Array.isArray(parsed.recordings) ? parsed : { recordings: [] };
  } catch (_error) {
    return { recordings: [] };
  }
}

function writeManifest(manifest) {
  ensureRoot();
  const manifestPath = getManifestPath();
  const tmpPath = `${manifestPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  fs.renameSync(tmpPath, manifestPath);
}

function updateRecording(id, updater) {
  const manifest = readManifest();
  const index = manifest.recordings.findIndex((item) => item.id === id);
  if (index < 0) return null;
  const next = updater(manifest.recordings[index]);
  manifest.recordings[index] = next;
  writeManifest(manifest);
  return next;
}

function createRecording({ sessionId, licenseId, mimeType }) {
  ensureRoot();
  const now = new Date();
  const id = `camrec-${now.getTime()}-${crypto.randomBytes(4).toString("hex")}`;
  const folder = path.join(getRecordingRoot(), dateFolderName(now));
  fs.mkdirSync(folder, { recursive: true });
  const filePath = path.join(folder, `session_${sessionId}_${now.getTime()}.webm`);
  fs.writeFileSync(filePath, Buffer.alloc(0));

  const record = {
    id,
    session_id: Number(sessionId),
    license_id: Number(licenseId),
    status: "recording",
    started_at: now.toISOString(),
    ended_at: null,
    updated_at: now.toISOString(),
    mime_type: mimeType || "video/webm",
    file_path: filePath,
    file_url: toPublicPath(filePath),
    chunks: 0,
    size_bytes: 0
  };

  const manifest = readManifest();
  manifest.recordings.unshift(record);
  manifest.recordings = manifest.recordings.slice(0, 500);
  writeManifest(manifest);
  return toPublicRecord(record);
}

function getRecording(id) {
  const record = readManifest().recordings.find((item) => item.id === id);
  if (!record) return null;
  return { ...record, file_url: toPublicPath(record.file_url) };
}

function assertClientCanUse(record, licenseId) {
  if (!record) {
    const error = new Error("CAMERA_RECORDING_NOT_FOUND");
    error.statusCode = 404;
    throw error;
  }
  if (Number(record.license_id) !== Number(licenseId)) {
    const error = new Error("No permission");
    error.statusCode = 403;
    throw error;
  }
}

function appendChunk({ id, licenseId, buffer }) {
  const current = getRecording(id);
  assertClientCanUse(current, licenseId);
  if (!Buffer.isBuffer(buffer) || !buffer.length) return toPublicRecord(current);
  fs.appendFileSync(current.file_path, buffer);
  const stat = fs.statSync(current.file_path);
  const updated = updateRecording(id, (record) => ({
    ...record,
    chunks: Number(record.chunks || 0) + 1,
    size_bytes: stat.size,
    updated_at: new Date().toISOString()
  }));
  return toPublicRecord(updated);
}

function stopRecording({ id, licenseId }) {
  const current = getRecording(id);
  assertClientCanUse(current, licenseId);
  const updated = updateRecording(id, (record) => ({
    ...record,
    status: "stopped",
    ended_at: record.ended_at || new Date().toISOString(),
    updated_at: new Date().toISOString()
  }));
  return toPublicRecord(updated);
}

function getRecentRecordings({ sessionId, limit = 5 } = {}) {
  const rows = readManifest().recordings
    .filter((item) => !sessionId || Number(item.session_id) === Number(sessionId))
    .slice(0, limit)
    .map((item) => toPublicRecord(item));
  return rows;
}

module.exports = {
  createRecording,
  appendChunk,
  stopRecording,
  getRecentRecordings,
  toPublicPath
};
