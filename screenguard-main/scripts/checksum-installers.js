const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");
const INSTALLERS_DIR = path.join(ROOT, "build", "installers");
const OUTPUT_FILE = path.join(INSTALLERS_DIR, "SHA256SUMS.txt");

function walk(dir, output = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(fullPath, output);
      continue;
    }
    if (!entry.isFile()) continue;
    const normalized = fullPath.replace(/\\/g, "/").toLowerCase();
    if (!normalized.endsWith(".exe")) continue;
    if (!normalized.includes("setup")) continue;
    if (normalized.includes("/win-unpacked/")) continue;
    output.push(fullPath);
  }
  return output;
}

function sha256(filePath) {
  const hash = crypto.createHash("sha256");
  const stream = fs.createReadStream(filePath);
  return new Promise((resolve, reject) => {
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", reject);
  });
}

async function main() {
  if (!fs.existsSync(INSTALLERS_DIR)) {
    throw new Error(`Installers directory not found: ${INSTALLERS_DIR}`);
  }

  const exeFiles = walk(INSTALLERS_DIR).sort((a, b) => a.localeCompare(b, "en"));
  if (!exeFiles.length) {
    throw new Error(`No .exe installers found under: ${INSTALLERS_DIR}`);
  }

  const lines = [];
  lines.push(`# ScreenGuard installer SHA256 checksums`);
  lines.push(`# Generated at: ${new Date().toISOString()}`);
  lines.push(`# Base: build/installers`);
  lines.push("");

  for (const filePath of exeFiles) {
    const hash = await sha256(filePath);
    const relativePath = path.relative(INSTALLERS_DIR, filePath).replace(/\\/g, "/");
    lines.push(`${hash}  ${relativePath}`);
  }

  lines.push("");
  fs.writeFileSync(OUTPUT_FILE, lines.join("\n"), "utf8");
  console.log(`Wrote ${OUTPUT_FILE} (${exeFiles.length} installers).`);
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
