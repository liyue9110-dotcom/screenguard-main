# ScreenGuard Smoke Test

## 目标
- 30 秒内验证 API 核心链路（`smoke-test:api`）
- 30 秒内验证 WebRTC 信令链路（`smoke-test:webrtc`）
- 120 秒内验证客户端关键 UI 链路（`smoke-test:ui`）

失败时自动输出：
- HTML 报告：`reports/html`
- 机器可读结果：`reports/results.json`
- 失败截图/视频/trace：`reports/artifacts`

## 运行前准备
1. 启动服务端（`http://127.0.0.1:3000` 可访问）
2. 若要执行完整 UI 登录链路，准备可用 License，并设置环境变量：
   - PowerShell: `$env:SG_E2E_LICENSE_KEY="SG-XXXX-XXXX-XXXX"`
3. 首次运行安装浏览器：
   - `npm run smoke-test:install-browsers`

## 命令
- 全量：`npm run smoke-test`
- API：`npm run smoke-test:api`
- WebRTC：`npm run smoke-test:webrtc`
- UI：`npm run smoke-test:ui`
- 打开报告：`npm run smoke-test:report`

## 常用环境变量
- `SG_API_BASE`（默认 `http://127.0.0.1:3000`）
- `SG_ADMIN_KEY`（默认 `sg-admin-secret-change-in`）
- `SG_E2E_LICENSE_KEY`（不设置时，需真实授权的用例会自动跳过）
- `SG_CLIENT_MAIN`（默认 `../client-app/main.js`）
- `SG_REQUIRE_VALID_LICENSE=1`（强制要求 License 用例执行）

## 质检建议
1. 先跑 `smoke-test:api` 和 `smoke-test:webrtc`，确认基础链路稳定。
2. 再跑 `smoke-test:ui`，重点看：
   - 启动进入硬件检测页
   - License 登录后进入观看页
   - 断流后显示自动重连提示
