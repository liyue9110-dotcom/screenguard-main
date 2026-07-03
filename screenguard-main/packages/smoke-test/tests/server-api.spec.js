const { test, expect } = require("@playwright/test");
const axios = require("axios");
const { env, shouldSkipLicenseFlow } = require("./helpers/env");

function adminHeaders() {
  return { "x-admin-key": env.adminKey };
}

async function loginWithValidLicense() {
  const res = await axios.post(`${env.apiBase}/api/auth/login`, {
    licenseKey: env.validLicenseKey,
    deviceId: env.deviceId,
    deviceInfo: {
      userAgent: "smoke-test",
      platform: "playwright"
    }
  });
  return res.data;
}

test.describe("服务端 API 冒烟测试 @api", () => {
  test("TC-A01 健康检查", async () => {
    const res = await axios.get(`${env.apiBase}/api/health`);
    expect(res.status).toBe(200);
    expect(res.data.ok).toBe(true);
  });

  test("TC-A02 无 Token 访问流状态应被拒绝", async () => {
    await expect(async () => {
      await axios.get(`${env.apiBase}/api/stream/status`);
    }).rejects.toMatchObject({ response: { status: 401 } });
  });

  test("TC-A03 管理员可访问流状态", async () => {
    const res = await axios.get(`${env.apiBase}/api/stream/status`, {
      headers: adminHeaders()
    });
    expect(res.status).toBe(200);
    expect(res.data).toHaveProperty("state");
  });

  test("TC-A04 错误 License 登录失败", async () => {
    await expect(async () => {
      await axios.post(`${env.apiBase}/api/auth/login`, {
        licenseKey: env.invalidLicenseKey,
        deviceId: env.deviceId,
        deviceInfo: {
          userAgent: "smoke-test",
          platform: "playwright"
        }
      });
    }).rejects.toMatchObject({ response: { status: 401 } });
  });

  test("TC-A05 正确 License 登录并返回 token", async () => {
    test.skip(shouldSkipLicenseFlow(), "未提供 SG_E2E_LICENSE_KEY，跳过需要真实授权的用例");
    const data = await loginWithValidLicense();
    expect(data.token).toBeTruthy();
    expect(data.days_remaining).toBeGreaterThan(0);
  });

  test("TC-A06 无 token 刷新应被拒绝", async () => {
    await expect(async () => {
      await axios.post(`${env.apiBase}/api/auth/refresh`);
    }).rejects.toMatchObject({ response: { status: 401 } });
  });

  test("TC-A07 拉取推流 options", async () => {
    const res = await axios.get(`${env.apiBase}/api/stream/options`, {
      headers: adminHeaders()
    });
    expect(res.status).toBe(200);
    expect(Array.isArray(res.data.resolutions)).toBe(true);
    expect(Array.isArray(res.data.fps)).toBe(true);
    expect(Array.isArray(res.data.bitrates)).toBe(true);
  });

  test("TC-A08 拉取 runtime 结构", async () => {
    const res = await axios.get(`${env.apiBase}/api/stream/runtime`, {
      headers: adminHeaders()
    });
    expect(res.status).toBe(200);
    expect(res.data).toHaveProperty("state");
    expect(res.data).toHaveProperty("config");
  });

  test("TC-A09 monitor 鉴权校验", async () => {
    await expect(async () => {
      await axios.get(`${env.apiBase}/api/monitor/overview`);
    }).rejects.toMatchObject({ response: { status: 401 } });
  });

  test("TC-A10 monitor overview", async () => {
    const res = await axios.get(`${env.apiBase}/api/monitor/overview`, {
      headers: adminHeaders()
    });
    expect(res.status).toBe(200);
    expect(res.data).toHaveProperty("client");
    expect(res.data).toHaveProperty("stream");
  });
});
