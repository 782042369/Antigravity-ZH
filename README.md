# Antigravity-ZH

把 Antigravity 桌面客户端（Windows / macOS）的界面切换成简体中文。

使用客户端**自带的官方中文语言包**，不是机翻词库，本仓库也不包含任何翻译文件。

**已适配 Antigravity 2.42.0**，修复旧脚本提示“找不到语言开关”的问题。已安装过汉化的用户，更新客户端后可直接重新运行安装脚本，无需先卸载。

> 非官方工具，与 Google 无关。它会修改客户端安装目录里的文件，不在官方支持范围内，请自行判断是否使用。

## 原理

Antigravity 2.42.0 内置了 30 份语言文件，简体中文和英文各有 7311 条文案，键名一一对应。客户端通过实验开关 `enable-i18n` 控制是否启用多语言功能。如果你的客户端已经可以在 **Settings → Appearance → Language** 里选择简体中文，直接选择即可，无需运行脚本。

语言包和整套界面资源都内嵌在 `resources\bin\language_server.exe`（macOS 为 `Contents/Resources/bin/language_server`）里。这个程序本身支持两个启动参数：

- `--locale`：指定界面语言
- `--web_bundle_path`：改用指定目录里的界面资源，而不是内嵌的那份

脚本做的事情就是：

1. 从 `language_server` 里把官方界面资源抽出来，放到 `%LOCALAPPDATA%\antigravity-zh\webui`（macOS 为 `~/Library/Application Support/antigravity-zh/webui`）
2. 在抽出来的 `main.js` 里改一处，把语言包开关从"跟随实验"改成"开启"
3. 让客户端启动 `language_server` 时带上 `--locale zh-CN` 和 `--web_bundle_path`

语言包文件本身不做任何修改。

## 使用

### Windows

1. 完全退出 Antigravity：关掉所有窗口，再到右下角托盘图标右键 → Quit
2. 下载本仓库（Code → Download ZIP）并解压
3. 双击 `一键安装中文.cmd`
4. 重新打开 Antigravity

2.42.0 会优先使用你手动选过的界面语言。脚本保留这个偏好，未手动选择时默认使用简体中文。若重启后仍显示英文，请检查 **Settings → Appearance → Language**（如果有此选项）。

想换回英文，双击 `卸载-恢复英文.cmd`。

### macOS

1. 完全退出 Antigravity：按 `Cmd + Q`，或在顶部菜单栏图标中点击退出
2. 下载本仓库（Code → Download ZIP）并解压
3. 双击 `macOS一键安装中文.command`
4. 重新打开 Antigravity

2.42.0 会优先使用你手动选过的界面语言；未手动选择时默认使用简体中文。若重启后仍显示英文，请检查 **Settings → Appearance → Language**（如果有此选项）。

首次下载 ZIP 解压后，如果 macOS 拦截并提示"无法验证开发者"，可以右键 `macOS一键安装中文.command` →"打开"；或者打开终端进入解压目录执行：

```bash
xattr -dr com.apple.quarantine .
./macOS一键安装中文.command
```

想换回英文，双击 `macOS卸载-恢复英文.command`。

如果 `/Applications/Antigravity.app` 属于管理员权限目录、运行提示无写入权限，请在终端里使用 `sudo` 执行（见下方命令行用法）。

## 适用范围

- Windows 10 / 11（64 位）：不联网，不需要安装 Node.js 或 Python，只用系统自带的 PowerShell
- macOS（Intel / Apple Silicon）：不联网，不需要安装 Node.js 或 Python（优先使用系统 Node.js >= 18，没有时自动复用客户端内置运行时）
- Antigravity 桌面客户端，不是浏览器网页版
- 已适配 Antigravity 2.42.0 并保留对 2.41.1 的支持（Windows 部分已同步上游 [a3974892-cmd/Antigravity-ZH](https://github.com/a3974892-cmd/Antigravity-ZH) 适配；macOS 部分已在 2.42.0 界面脚本与 `languageServer.js` 副本上完成补丁与语法验证）

脚本开始时会先做检查。如果当前版本没有中文语言包、不支持所需参数，或者代码结构对不上，会直接停下并提示，不改动客户端。

## 改了哪些文件

| 位置（Windows / macOS） | 改动 |
| --- | --- |
| `resources\app.asar`<br>`Contents/Resources/app.asar` | 解包成 `resources\app`（macOS 为 `Contents/Resources/app`）目录，原文件改名为 `app.asar.orig-zh` 作为备份 |
| `resources\app\dist\languageServer.js`<br>`Contents/Resources/app/dist/languageServer.js` | 插入一小段代码，给本机的 `language_server` 加上两个启动参数 |
| `%LOCALAPPDATA%\antigravity-zh\webui`<br>`~/Library/Application Support/antigravity-zh/webui` | 新建，存放抽出来的官方界面资源 |

不会改动的东西：

- Windows：`Antigravity.exe` 和 `language_server.exe`（数字签名保持有效）
- macOS：`Contents/MacOS/Antigravity` 和 `Contents/Resources/bin/language_server` 等可执行文件不做修改，也不对 `.app` 做重签
- 对话记录、登录状态、项目配置
- 注册表、启动项、计划任务（macOS 不改钥匙串与隐私权限配置）

卸载脚本会把以上改动全部还原。

## 已知情况

- **客户端更新后可能恢复英文**：重新双击 `一键安装中文.cmd`（macOS 为 `macOS一键安装中文.command`）即可，脚本会按新版本重新抽取语言包。
- **WSL 和远程 SSH**：参数只加给本机的 `language_server`，远端窗口使用客户端原有的语言设置。
- **部分文案仍是英文**：2.42.0 的简体中文包中有 245 条与英文相同，其中也包括产品名等无需翻译的内容。
- **项目名、模型名、代码、终端输出不翻译。**
- 如果装过别的汉化工具，建议先卸载再装本工具。

### macOS 已知情况与风险提示

- **应用包签名校验会失效**：修改 `Contents/Resources/` 会使 `.app` 包整体代码签名校验失效。本工具不修改可执行文件，也不做重签（避免影响钥匙串与系统隐私权限），日常可正常打开使用。
- **客户端内置自动更新可能失败**：自动更新过程可能因 `.app` 签名校验不通过而失败。届时可先运行 `macOS卸载-恢复英文.command` 还原后再更新，或手动下载新版 DMG 覆盖安装后重装汉化。

## 安全设计

- 在临时目录里生成并校验文件。脚本只修改从 `window.__APP_CONFIG__` 读取语言的初始化代码；找不到或有多处匹配时，停止安装，保留现有客户端。
- 备份始终与当前客户端版本一致：更新后重装会刷新备份；卸载时如果已有新版 `app.asar`，保留新版文件，不用旧备份覆盖。
- 安装前检查 `app.asar` 或备份的版本与客户端一致，不一致时停止安装。
- 脚本不联网，不下载任何东西，所有文件都来自你本机已安装的客户端。

## 目录结构

```
一键安装中文.cmd
卸载-恢复英文.cmd
macOS一键安装中文.command
macOS卸载-恢复英文.command
使用说明.txt
tools/
  common.ps1            Windows 安装和卸载共用的函数
  install-zh.ps1        Windows 安装
  uninstall-zh.ps1      Windows 卸载还原
  macos-common.mjs      macOS 安装和卸载共用的函数
  install-zh-mac.mjs    macOS 安装
  uninstall-zh-mac.mjs  macOS 卸载还原
```

### 命令行用法

Windows 也可以直接在 PowerShell 里运行，支持指定安装目录：

```powershell
powershell -ExecutionPolicy Bypass -File tools\install-zh.ps1 -AppDir "D:\Apps\Antigravity"
```

macOS 可以在终端运行 `.command` 脚本，支持 `--app-dir`、`--work-dir`、`--no-pause` 以及管理员安装时的 `sudo`：

```bash
# 默认路径安装 / 卸载
./macOS一键安装中文.command
./macOS卸载-恢复英文.command

# 指定客户端目录、工作目录或跳过结束暂停
./macOS一键安装中文.command --app-dir "/Applications/Antigravity.app" --work-dir "$HOME/Library/Application Support/antigravity-zh" --no-pause

# 管理员安装目录无写权限时使用 sudo
sudo ./macOS一键安装中文.command
sudo ./macOS卸载-恢复英文.command
```

## 致谢

思路和初版脚本来自网友分享，本仓库在其基础上做了改进：备份不再过期、安装失败可回退、不影响 WSL 和远程 SSH、退出检测覆盖托盘后台进程，并新增 macOS 支持。

## 免责声明

本工具仅供个人学习和自用。Antigravity 是 Google 的产品和商标，界面文案的版权归 Google 所有。使用本工具造成的任何问题由使用者自行承担。
