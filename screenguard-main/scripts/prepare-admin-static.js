const fs = require("fs");
const path = require("path");

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

const root = path.resolve(__dirname, "..");
const adminDist = path.join(root, "packages", "admin-web", "dist");
const serverStatic = path.join(root, "packages", "server-app", "admin-web");

if (!fs.existsSync(adminDist)) {
  throw new Error(`admin dist not found: ${adminDist}`);
}

if (fs.existsSync(serverStatic)) {
  fs.rmSync(serverStatic, { recursive: true, force: true });
}

copyDir(adminDist, serverStatic);
console.log(`admin static prepared: ${serverStatic}`);
