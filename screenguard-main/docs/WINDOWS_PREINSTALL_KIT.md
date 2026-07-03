# ScreenGuard Windows 前置工具包说明

本文档用于真实交付前的 Windows 机器准备。目标是让现场人员先完成环境准备，再安装 ScreenGuard 服务端或客户端，避免启动后才暴露 `SequelizeConnectionRefusedError`、端口不通、客户端发现不到服务端等问题。

## 角色区分

### 服务端电脑必须准备

1. Windows 10/11 x64，建议管理员账号安装。
2. MySQL Server 或 MariaDB，本机监听 `127.0.0.1:3306`。
3. 已初始化 `screenguard` 数据库、`screenguard` 用户和表结构。
4. Windows 防火墙放行服务端入站端口：
   - TCP `3000`：API、后台管理、信令
   - TCP `8000`：HTTP-FLV 拉流
   - UDP `39200`：局域网自动发现
   - TCP `1935`：RTMP 推流内部端口，通常仅本机使用
5. 允许服务端程序采集屏幕/窗口。

### 客户端电脑必须准备

1. Windows 10/11 x64。
2. 摄像头、麦克风、扬声器可用。
3. 与服务端在同一局域网，能访问服务端 TCP `3000`、TCP `8000`，并允许 UDP `39200` 自动发现。
4. 不需要安装 MySQL、Node.js、npm、Git、Chrome。

## 已经内置在安装包里的内容

1. Electron/Chromium 运行时。
2. Node.js 运行环境和依赖包。
3. 服务端 FFmpeg 推流组件。
4. 后台管理网页静态资源。
5. 默认保密协议和品牌 Logo。

现场人员不需要单独安装 Node.js、npm、Git、FFmpeg。

## 建议制作的前置工具包

建议给现场一个压缩包，例如 `ScreenGuard-Windows-Preinstall-Kit.zip`，包含：

1. `ScreenGuard-Preflight.ps1`：环境检查脚本。
2. MySQL/MariaDB 安装包：固定一个版本，不追最新版。
3. `Init-ScreenGuard-Database.ps1`：数据库初始化脚本，会自动查找 `mysql.exe` 和 `init.sql`。
4. `init.sql`：数据库初始化脚本，来自 `packages/server-app/sql/init.sql`。
5. `README-现场安装流程.pdf`：给非技术人员看的步骤。
6. ScreenGuard 服务端安装包。
7. ScreenGuard 客户端安装包。

## 标准安装顺序

### 服务端电脑

1. 安装 MySQL/MariaDB。
2. 确认 `3306` 端口监听。
3. 执行数据库初始化脚本：

```powershell
powershell -ExecutionPolicy Bypass -File .\Init-ScreenGuard-Database.ps1
```

如果脚本不在当前目录，可以指定 SQL：

```powershell
powershell -ExecutionPolicy Bypass -File .\Init-ScreenGuard-Database.ps1 -SqlFile .\init.sql
```

4. 运行 `ScreenGuard-Preflight.ps1 -Role Server -OpenFirewall`。
5. 安装 ScreenGuard 服务端。
6. 打开服务端，确认后台管理能进入。
7. 在服务端工作台设置目标客户端 IP。

### 客户端电脑

1. 运行 `ScreenGuard-Preflight.ps1 -Role Client -ServerIp <服务端IP>`。
2. 安装 ScreenGuard 客户端。
3. 打开客户端，完成硬件检测、协议确认、License 登录、观看测试。

## 当前必须特别注意

当前服务端依赖 MySQL/MariaDB。本机没有数据库时，服务端会启动失败，表现为：

```text
SequelizeConnectionRefusedError
```

这说明服务端连不上数据库，不是推流功能坏了。

后续如果要进一步降低现场部署复杂度，建议把服务端数据库改成内置 SQLite，或把 MariaDB 做成随服务端自动安装和初始化的组件。这样普通现场只安装一个服务端包就能跑。
