# Antigravity-ZH

把 Antigravity 桌面客户端（Windows）的界面切换成简体中文。

使用客户端**自带的官方中文语言包**。本仓库不包含翻译文件。

**已适配 Antigravity 2.42.0**，修复旧脚本提示“找不到语言开关”的问题。已安装过汉化的用户，更新客户端后可直接重新运行安装脚本，无需先卸载。

> 非官方工具，与 Google 无关。它会修改客户端安装目录里的文件，不在官方支持范围内，请自行判断是否使用。

> **Mac 用户**：本仓库只支持 Windows。macOS 可看社区独立实验项目 [jchen0102/Antigravity-Native-ZH](https://github.com/jchen0102/Antigravity-Native-ZH)（由 [@jchen0102](https://github.com/jchen0102) 维护，与本仓库无关；在 Apple Silicon 的 2.41.2 上测试可加载内置中文，少量文案如 Knowledge Work、Software Engineering、Remote 仍可能显示英文）。Windows 用户继续用本仓库即可。

## 原理

Antigravity 2.42.0 内置了 30 份语言文件。简体中文和英文各有 7311 条文案，键名一一对应。客户端通过实验开关 `enable-i18n` 控制是否启用多语言功能。如果你的客户端已经可以在 **Settings → Appearance → Language** 里选择简体中文，直接选择即可，无需运行脚本。

语言包和整套界面资源都内嵌在 `resources\bin\language_server.exe` 里。这个程序本身支持两个启动参数：

- `--locale`：指定界面语言
- `--web_bundle_path`：改用指定目录里的界面资源，而不是内嵌的那份

脚本做的事情就是：

1. 从 `language_server.exe` 里把官方界面资源抽出来，放到 `%LOCALAPPDATA%\antigravity-zh\webui`
2. 在抽出来的 `main.js` 里改一处，把语言包开关从"跟随实验"改成"开启"
3. 让客户端启动 `language_server` 时带上 `--locale zh-CN` 和 `--web_bundle_path`

语言包文件本身不做任何修改。

## 使用

1. 完全退出 Antigravity：关掉所有窗口，再到右下角托盘图标右键 → Quit
2. 下载本仓库（Code → Download ZIP）并解压
3. 双击 `一键安装中文.cmd`
4. 重新打开 Antigravity

2.42.0 会优先使用你手动选过的界面语言。脚本保留这个偏好，未手动选择时默认使用简体中文。若重启后仍显示英文，请检查 **Settings → Appearance → Language**（如果有此选项）。

想换回英文，双击 `卸载-恢复英文.cmd`。

## 适用范围

- Windows 10 / 11（64 位）
- Antigravity 桌面客户端，不是浏览器网页版
- 已在 2.42.0 客户端副本上测试安装、重装和卸载，在本地语言服务器的欢迎页验证了中文显示。保留对 2.41.1 的支持。
- 不联网，不需要安装 Node.js 或 Python，只用系统自带的 PowerShell

脚本开始时会先做检查。如果当前版本没有中文语言包、不支持所需参数，或者代码结构对不上，会直接停下并提示，不改动客户端。

## 改了哪些文件

| 位置 | 改动 |
| --- | --- |
| `resources\app.asar` | 解包成 `resources\app` 目录，原文件改名为 `app.asar.orig-zh` 作为备份 |
| `resources\app\dist\languageServer.js` | 插入一小段代码，给本机的 `language_server` 加上两个启动参数 |
| `%LOCALAPPDATA%\antigravity-zh\webui` | 新建，存放抽出来的官方界面资源 |

不会改动的东西：

- `Antigravity.exe` 和 `language_server.exe`（数字签名保持有效）
- 对话记录、登录状态、项目配置
- 注册表、启动项、计划任务

卸载脚本会把以上改动全部还原。

## 已知情况

- **客户端更新后可能恢复英文**：重新双击 `一键安装中文.cmd`，脚本会按新版本重新抽取语言包。
- **WSL 和远程 SSH**：脚本只给本机的 `language_server` 添加参数，远端窗口使用客户端原有的语言设置。
- **部分文案仍是英文**：2.42.0 的简体中文包中有 245 条与英文相同，其中也包括产品名等无需翻译的内容。
- **项目名、模型名、代码、终端输出不翻译。**
- 如果装过别的汉化工具，建议先卸载再装本工具。

## 安全设计

- 在临时目录里生成并校验文件。脚本只修改从 `window.__APP_CONFIG__` 读取语言的初始化代码；找不到或有多处匹配时，停止安装，保留现有客户端。
- 更新后重装会刷新备份；卸载时如果已有新版 `app.asar`，会保留新版文件。
- 安装前检查 `app.asar` 或备份的版本，发现与客户端版本不一致时停止安装。
- 脚本不联网，不下载任何东西，所有文件都来自你本机已安装的客户端。

## 目录结构

```
一键安装中文.cmd
卸载-恢复英文.cmd
使用说明.txt
tools\
  common.ps1        安装和卸载共用的函数
  install-zh.ps1    安装
  uninstall-zh.ps1  卸载还原
```

也可以直接在 PowerShell 里运行，支持指定安装目录：

```powershell
powershell -ExecutionPolicy Bypass -File tools\install-zh.ps1 -AppDir "D:\Apps\Antigravity"
```

## 致谢

思路和初版脚本来自网友分享，本仓库在其基础上做了改进：备份不再过期、安装失败可回退、不影响 WSL 和远程 SSH、退出检测覆盖托盘后台进程。

## 免责声明

本工具仅供个人学习和自用。Antigravity 是 Google 的产品和商标，界面文案的版权归 Google 所有。使用本工具造成的任何问题由使用者自行承担。
