const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

async function main() {
  const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), "screenguard-update-test-"));
  process.env.SG_DATA_DIR = path.join(testRoot, "data");
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" }
  });
  const signingDir = path.join(process.env.SG_DATA_DIR, "updates");
  fs.mkdirSync(signingDir, { recursive: true });
  fs.writeFileSync(path.join(signingDir, "signing-private.pem"), privateKey, { mode: 0o600 });
  const installerPath = path.join(testRoot, "ScreenGuard-client-Setup-9.9.9.exe");
  const installerContent = Buffer.from("ScreenGuard update center integration fixture\n", "utf8");
  fs.writeFileSync(installerPath, installerContent);

  try {
    const service = require("../packages/server-app/src/services/update-center.service");
    assert.equal(service.compareVersions("2.1.1", "2.1.0"), 1);
    assert.equal(service.compareVersions("2.1.0", "2.1.0"), 0);
    assert.equal(service.compareVersions("2.1.0-beta", "2.1.0"), -1);

    const release = await service.publishRelease({
      fields: {
        app: "client",
        channel: "test",
        version: "9.9.9",
        releaseNotes: "自动升级测试",
        mandatory: "false"
      },
      file: {
        path: installerPath,
        originalname: "ScreenGuard-client-Setup-9.9.9.exe"
      }
    });
    assert.equal(release.version, "9.9.9");
    assert.equal(release.sha256, crypto.createHash("sha256").update(installerContent).digest("hex"));
    assert.equal(
      crypto.verify(
        null,
        Buffer.from(service.releaseSignaturePayload(release), "utf8"),
        publicKey,
        Buffer.from(release.signature, "base64")
      ),
      true
    );

    const check = service.checkForUpdate({
      app: "client",
      channel: "test",
      currentVersion: "2.1.0",
      apiBase: "http://127.0.0.1:13000"
    });
    assert.equal(check.updateAvailable, true);
    assert.equal(check.release.version, "9.9.9");
    assert.match(check.release.downloadUrl, /^http:\/\/127\.0\.0\.1:13000\/api\/updates\/download\//);
    assert.equal(fs.existsSync(service.resolveReleaseFile(service.getRelease("client", "test"))), true);

    const removed = service.unpublishRelease("client", "test");
    assert.deepEqual(removed, { ok: true, removed: true });
    assert.equal(service.getRelease("client", "test"), null);
    console.log("update center integration test passed");
  } finally {
    fs.rmSync(testRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
