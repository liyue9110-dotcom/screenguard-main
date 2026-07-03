# ScreenGuard 客户局域网测试操作手册

版本：V2.0.0 测试版
适用场景：客户现场局域网内联调测试
更新日期：2026-05-18

## 1. 测试目标

本手册用于指导客户在局域网内完成 ScreenGuard 服务端和客户端联调。

完成后应达到以下效果：

1. 服务端电脑可以采集并推送画面。
2. 客户端电脑可以登录 License。
3. 客户端电脑可以观看服务端画面。
4. 客户端和服务端可以导出诊断报告，便于问题定位。

## 2. 测试前确认

请先确认以下条件：

| 检查项 | 要求 |
|---|---|
| 服务端电脑 | Windows 10/11，64 位 |
| 客户端电脑 | Windows 10/11，64 位 |
| 网络 | 两台电脑在同一个局域网内 |
| 服务端数据库 | 已安装 MySQL Server |
| 服务端安装包 | 已准备 `ScreenGuard服务端-Setup-2.0.0.exe` |
| 客户端安装包 | 已准备 `ScreenGuard客户端-Setup-2.0.0.exe` |
| 客户端硬件 | 摄像头、麦克风、扬声器可用 |

重要提醒：本测试版用于局域网联调。如果两台电脑不在同一个局域网，本版本不能直接连接。

## 3. 服务端电脑安装步骤

### 3.1 安装 MySQL Server

服务端电脑需要先安装 MySQL Server。

官方下载地址：

```text
https://dev.mysql.com/downloads/installer/
```

安装建议：

| 安装项 | 建议选择 |
|---|---|
| Config Type | Development Computer 或 Server Computer |
| TCP/IP | 勾选 |
| Port | 3306 |
| Windows Service | 勾选开机自启 |
| Root Password | 由客户现场人员设置并保存 |

安装完成后，在服务端电脑打开 PowerShell，执行：

```powershell
Test-NetConnection 127.0.0.1 -Port 3306
```

如果看到：

```text
TcpTestSucceeded : True
```

说明 MySQL 端口正常。

### 3.2 初始化数据库

将以下两个文件放在同一个文件夹：

```text
Init-ScreenGuard-Database.ps1
init.sql
```

在该文件夹空白处按住 Shift，点击鼠标右键，选择“在终端中打开”或“在 PowerShell 中打开”。

执行：

```powershell
powershell -ExecutionPolicy Bypass -File .\Init-ScreenGuard-Database.ps1
```

执行过程中如提示输入 MySQL root 密码，请输入刚才安装 MySQL 时设置的密码。

看到类似以下提示，表示初始化完成：

```text
OK: screenguard 数据库、账号和表结构已初始化。
```

### 3.3 安装 ScreenGuard 服务端

双击安装：

```text
ScreenGuard服务端-Setup-2.0.0.exe
```

安装完成后，打开“ScreenGuard 服务端”。

如果服务端界面底部没有数据库错误，说明服务端启动正常。

### 3.4 放行服务端防火墙端口

在服务端电脑，以管理员身份打开 PowerShell。

进入服务端安装目录，例如：

```powershell
cd "D:\screenguard\@screenguardserver-app"
```

执行：

```powershell
powershell -ExecutionPolicy Bypass -File ".\resources\tools\ScreenGuard-Preflight.ps1" -Role Server -OpenFirewall
```

如果看到端口检查和防火墙规则为 OK，说明服务端准备完成。

需要放行的端口包括：

| 端口 | 用途 |
|---|---|
| TCP 3000 | 登录、后台、控制通信 |
| TCP 8000 | 视频观看 |
| UDP 39200 | 局域网自动发现 |

## 4. 查询服务端和客户端 IP

### 4.1 查询服务端 IP

在服务端电脑 PowerShell 执行：

```powershell
ipconfig
```

找到正在使用的网卡 IPv4 地址，例如：

```text
IPv4 地址 . . . . . . . . . . . : 192.168.0.100
```

请记录服务端 IP：

```text
服务端 IP：____________________
```

不要使用以下地址：

```text
127.0.0.1
localhost
169.254.x.x
```

### 4.2 查询客户端 IP

在客户端电脑 PowerShell 执行：

```powershell
ipconfig
```

找到正在使用的网卡 IPv4 地址，例如：

```text
IPv4 地址 . . . . . . . . . . . : 192.168.0.129
```

请记录客户端 IP：

```text
客户端 IP：____________________
```

## 5. 服务端后台创建 License

服务端启动后，在服务端电脑浏览器打开：

```text
http://127.0.0.1:3000/admin/
```

如果在其他电脑打开后台，请使用：

```text
http://服务端IP:3000/admin/
```

测试版默认 Admin Key：

```text
sg-admin-secret-change-in-production
```

### 5.1 创建客户

进入“客户与 License”页面。

填写客户名称、联系人、公司等信息，然后点击“新建客户”。

### 5.2 创建 License

选择客户，选择 License 类型和有效期，然后点击“新建 License”。

请复制生成的 License Key，后续客户端登录时使用。

请记录 License Key：

```text
License Key：____________________
```

## 6. 服务端添加目标客户端

在服务端软件界面找到“目标客户端分配”。

将客户端电脑 IP 填入列表，例如：

```text
192.168.0.129
```

点击“永久保存”。

说明：只有加入目标客户端列表的电脑，才允许连接服务端观看。

## 7. 客户端安装和登录

### 7.1 安装客户端

在客户端电脑双击安装：

```text
ScreenGuard客户端-Setup-2.0.0.exe
```

安装完成后打开“ScreenGuard 客户端”。

### 7.2 检查客户端是否发现服务端

客户端顶部会显示 API 和 FLV 地址。

正常情况下，应看到服务端 IP，例如：

```text
API: http://192.168.0.100:3000
FLV: http://192.168.0.100:8000
```

如果看到：

```text
API: http://127.0.0.1:3000
未发现服务端，当前回退到本机地址
```

说明客户端没有发现服务端，请检查网络、防火墙和目标客户端 IP。

### 7.3 客户端登录流程

按界面步骤操作：

1. 硬件检测。
2. 阅读并勾选保密条款。
3. 输入 License Key。
4. 点击“登录并创建会话”。
5. 完成拍照确认。
6. 进入观看界面。

## 8. 网络连通性测试

如果客户端无法登录或无法发现服务端，请在客户端电脑执行以下命令。

将 `服务端IP` 换成真实服务端 IP：

```powershell
Test-NetConnection 服务端IP -Port 3000
Test-NetConnection 服务端IP -Port 8000
```

例如：

```powershell
Test-NetConnection 192.168.0.100 -Port 3000
Test-NetConnection 192.168.0.100 -Port 8000
```

判断方式：

| 结果 | 含义 |
|---|---|
| TcpTestSucceeded: True | 端口连通，可以继续测试 |
| PingSucceeded: True，但 TCP False | 网络能到，但端口或防火墙未放行 |
| PingSucceeded: False，TCP False | 两台电脑网络不通，需先处理局域网 |

## 9. 服务端开始推流

在服务端软件中：

1. 选择采集模式。
2. 选择分辨率、帧率、码率。
3. 点击“开始推流”。
4. 确认状态显示为 streaming 或正在推流。

建议首次测试使用：

| 项目 | 建议值 |
|---|---|
| 分辨率 | 1280x720 |
| 帧率 | 15 |
| 码率 | 1500kbps |

首次跑通后，再逐步提高到 1920x1080、25fps、3000kbps。

## 10. 客户端观看

客户端进入观看界面后，点击“开始播放”。

正常情况应看到服务端画面。

如果无法播放，请检查：

1. 服务端是否已经开始推流。
2. 客户端顶部 FLV 地址是否为服务端 IP。
3. 客户端电脑能否访问服务端 `8000` 端口。
4. 服务端目标客户端是否已保存客户端 IP。

## 11. 导出诊断报告

如遇到问题，请导出诊断报告并发送给技术支持。

服务端：点击服务端右上角“导出诊断报告”。

客户端：点击客户端右上角“诊”按钮。

诊断报告通常会生成在：

1. 桌面。
2. 下载目录。
3. 软件数据目录。

文件名示例：

```text
ScreenGuard-Diagnostic-server-2026-05-18T10-30-00.zip
ScreenGuard-Diagnostic-client-2026-05-18T10-31-00.zip
```

请同时提供服务端和客户端两个诊断报告。

## 12. 常见问题

### 12.1 客户端提示 Failed to fetch

说明客户端没有正常连接到服务端。

请检查：

1. 客户端顶部 API 是否为服务端 IP。
2. 服务端软件是否打开。
3. `Test-NetConnection 服务端IP -Port 3000` 是否成功。
4. 服务端防火墙是否放行 `3000`。

### 12.2 客户端提示未发现服务端

请检查：

1. 服务端和客户端是否在同一局域网。
2. 服务端是否已启动。
3. 服务端防火墙是否放行 `3000`、`8000`、`39200`。
4. 服务端目标客户端列表是否添加了客户端 IP。

### 12.3 服务端启动后提示数据库错误

请检查：

1. MySQL 是否已安装。
2. MySQL 服务是否启动。
3. `Test-NetConnection 127.0.0.1 -Port 3306` 是否成功。
4. 是否已执行数据库初始化脚本。

### 12.4 客户端无法看到画面

请检查：

1. 服务端是否点击了“开始推流”。
2. 服务端状态是否正常。
3. 客户端是否能访问服务端 `8000` 端口。
4. 如仍无法解决，请导出诊断报告。

## 13. 客户反馈模板

如需反馈问题，请按以下格式填写：

```text
测试日期：
服务端电脑系统：
客户端电脑系统：
服务端 IP：
客户端 IP：
3000 端口测试结果：True / False
8000 端口测试结果：True / False
License 是否登录成功：是 / 否
是否看到画面：是 / 否
问题发生时间：
操作步骤：
错误截图：有 / 无
服务端诊断报告：有 / 无
客户端诊断报告：有 / 无
补充说明：
```
