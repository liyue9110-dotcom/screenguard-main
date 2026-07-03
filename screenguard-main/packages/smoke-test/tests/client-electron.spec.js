const { test, expect, _electron: electron } = require("@playwright/test");
const { env, shouldSkipLicenseFlow } = require("./helpers/env");

async function launchClient() {
  const app = await electron.launch({
    args: [env.clientAppMain]
  });
  const page = await app.firstWindow();
  return { app, page };
}

async function closeClient(app) {
  await app.close().catch(() => {});
}

async function goToLoginStep(page) {
  await page.getByRole("button", { name: "下一步" }).click();
  await page.getByRole("checkbox", { name: "我已阅读并同意遵守以上保密条款" }).isDisabled();
  await page.locator("#ndaScroll").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    el.dispatchEvent(new Event("scroll"));
  });
  await page.getByRole("checkbox", { name: "我已阅读并同意遵守以上保密条款" }).check();
  await page.getByRole("button", { name: "下一步" }).click();
  await expect(page.locator("#stepLogin")).toBeVisible();
}

async function installMockCamera(page) {
  await page.evaluate(() => {
    if (!navigator.mediaDevices) navigator.mediaDevices = {};
    const makeStream = () => {
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 360;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#1f2937";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#93c5fd";
      ctx.font = "20px sans-serif";
      ctx.fillText("SMOKE CAMERA", 180, 180);
      return canvas.captureStream(8);
    };
    navigator.mediaDevices.getUserMedia = async (constraints = {}) => {
      if (constraints.video) return makeStream();
      const ac = new (window.AudioContext || window.webkitAudioContext)();
      const dest = ac.createMediaStreamDestination();
      return dest.stream;
    };
  });
}

async function completePhotoStep(page) {
  await expect(page.locator("#stepPhoto")).toBeVisible({ timeout: 25_000 });
  await page.getByRole("button", { name: "拍照确认" }).click();
  await expect(page.getByRole("button", { name: "确认上传" })).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "确认上传" }).click();
  await expect(page.locator("#stepViewer")).toBeVisible({ timeout: 30_000 });
}

test.describe("客户端 Electron 冒烟 @ui", () => {
  test("TC-C01 应用启动并进入硬件检测页", async () => {
    const { app, page } = await launchClient();
    try {
      await expect(page.locator("#stepHardware")).toBeVisible();
      await expect(page.locator("#runtimeSub")).toContainText("API:");
      await expect(page.locator("#hwSpeaker")).toBeVisible();
      await expect(page.locator("#hwMic")).toBeVisible();
      await expect(page.locator("#hwCamera")).toBeVisible();
    } finally {
      await closeClient(app);
    }
  });

  test("TC-C02 License 登录并进入观看页", async () => {
    test.skip(shouldSkipLicenseFlow(), "未提供 SG_E2E_LICENSE_KEY，跳过需要真实授权的用例");
    const { app, page } = await launchClient();
    try {
      await installMockCamera(page);
      await goToLoginStep(page);
      await page.fill("#licenseInput", env.validLicenseKey);
      await page.getByRole("button", { name: "登录并创建会话" }).click();
      await completePhotoStep(page);
    } finally {
      await closeClient(app);
    }
  });

  test("TC-C03 断流后显示重连提示", async () => {
    test.skip(shouldSkipLicenseFlow(), "未提供 SG_E2E_LICENSE_KEY，跳过需要真实授权的用例");
    const { app, page } = await launchClient();
    try {
      await installMockCamera(page);
      await goToLoginStep(page);
      await page.fill("#licenseInput", env.validLicenseKey);
      await page.getByRole("button", { name: "登录并创建会话" }).click();
      await completePhotoStep(page);

      await page.fill("#streamUrl", "http://127.0.0.1:8999/live/missing.flv");
      await page.getByRole("button", { name: "开始播放" }).click();
      await expect(page.locator("#viewerMeta")).toContainText("自动重连", { timeout: 20_000 });
    } finally {
      await closeClient(app);
    }
  });
});
