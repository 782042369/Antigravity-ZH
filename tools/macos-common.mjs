/**
 * macOS 端 Antigravity 简体中文安装 / 卸载脚本共用工具模块（纯 Node.js ESM，零外部依赖）。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { execFileSync } from 'node:child_process';

// 在 ELECTRON_RUN_AS_NODE=1 模式下关闭 Electron 对 .asar 的虚拟文件系统拦截，
// 确保对 app.asar 的读写、改名与删除均作为普通文件处理。
if ('noAsar' in process || process.versions?.electron) {
    process.noAsar = true;
}

/** 注入到 languageServer.js 中的补丁标记字符串 */
export const PATCH_MARKER = 'antigravity-zh-patch';

/** ANSI 终端颜色映射 */
const ANSI = {
    reset: '\x1b[0m',
    cyan: '\x1b[36m',
    green: '\x1b[32m',
    yellow: '\x1b[33m',
    red: '\x1b[31m',
    gray: '\x1b[90m',
};

/**
 * 判断当前标准输出是否启用 ANSI 颜色。
 *
 * @returns {boolean} 是否输出彩色文本
 */
export function supportsColor() {
    if (process.env.NO_COLOR !== undefined) return false;
    return Boolean(process.stdout.isTTY);
}

/**
 * 按指定颜色格式化终端文本。
 *
 * @param {string} text - 待输出文本
 * @param {'cyan'|'green'|'yellow'|'red'|'gray'} [color] - 颜色名称
 * @returns {string} 带或不带 ANSI 转义码的字符串
 */
export function colorize(text, color) {
    if (!color || !supportsColor() || !ANSI[color]) return text;
    return `${ANSI[color]}${text}${ANSI.reset}`;
}

/**
 * 输出带颜色的一行日志。
 *
 * @param {string} [text=''] - 输出文本
 * @param {'cyan'|'green'|'yellow'|'red'|'gray'} [color] - 可选颜色
 * @returns {void}
 */
export function logLine(text = '', color) {
    console.log(colorize(text, color));
}

/**
 * 展开路径开头可能存在的波浪号 `~`。
 *
 * @param {string} inputPath - 原始路径字符串
 * @returns {string} 展开后的路径字符串
 */
export function expandTilde(inputPath) {
    if (!inputPath) return inputPath;
    if (inputPath === '~') return getRealUserHome();
    if (inputPath.startsWith('~/')) {
        return path.join(getRealUserHome(), inputPath.slice(2));
    }
    return inputPath;
}

/**
 * 去除路径末尾多余的斜杠（根目录 `/` 除外）。
 *
 * @param {string} targetPath - 原始路径
 * @returns {string} 规范化后的路径
 */
export function trimTrailingSlashes(targetPath) {
    if (!targetPath) return '';
    return targetPath.length > 1 ? targetPath.replace(/\/+$/, '') : targetPath;
}

/**
 * 解析命令行参数，支持 `--app-dir`、`--work-dir`、`--no-pause` 及 `=value` 写法。
 *
 * @param {string[]} argv - 命令行参数数组（通常为 `process.argv.slice(2)`）
 * @returns {{ appDir: string, workDir: string, workDirExplicit: boolean, noPause: boolean, help: boolean }} 解析后的参数对象
 */
export function parseCliArgs(argv) {
    let appDir = '';
    let workDir = '';
    let workDirExplicit = false;
    let noPause = false;
    let help = false;

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--no-pause') {
            noPause = true;
        } else if (arg === '-h' || arg === '--help') {
            help = true;
        } else if (arg === '--app-dir') {
            if (i + 1 >= argv.length) {
                throw new Error('参数 --app-dir 缺少路径值。');
            }
            appDir = argv[++i];
        } else if (arg.startsWith('--app-dir=')) {
            appDir = arg.slice('--app-dir='.length);
            if (!appDir) {
                throw new Error('参数 --app-dir= 缺少路径值。');
            }
        } else if (arg === '--work-dir') {
            if (i + 1 >= argv.length) {
                throw new Error('参数 --work-dir 缺少路径值。');
            }
            workDir = argv[++i];
            workDirExplicit = true;
        } else if (arg.startsWith('--work-dir=')) {
            workDir = arg.slice('--work-dir='.length);
            if (!workDir) {
                throw new Error('参数 --work-dir= 缺少路径值。');
            }
            workDirExplicit = true;
        } else {
            throw new Error(`未知参数：${arg}`);
        }
    }

    if (appDir) {
        appDir = trimTrailingSlashes(path.resolve(expandTilde(appDir)));
    }
    if (workDir) {
        workDir = trimTrailingSlashes(path.resolve(expandTilde(workDir)));
    }

    return { appDir, workDir, workDirExplicit, noPause, help };
}

/**
 * 获取当前是否通过 `sudo` 以 root 身份运行，以及原始用户的 UID/GID。
 *
 * @returns {{ active: boolean, user: string, uid: number, gid: number }} sudo 上下文信息
 */
export function getSudoOwner() {
    const user = process.env.SUDO_USER || '';
    const uid = Number.parseInt(process.env.SUDO_UID || '', 10);
    const gid = Number.parseInt(process.env.SUDO_GID || '', 10);
    const isRoot = typeof process.getuid === 'function' ? process.getuid() === 0 : false;
    const active = Boolean(isRoot && user && user !== 'root' && Number.isInteger(uid) && uid >= 0 && Number.isInteger(gid) && gid >= 0);
    return { active, user, uid, gid };
}

/**
 * 获取真实用户主目录；在 `sudo` 环境下优先定位到 `SUDO_USER` 的主目录。
 *
 * @returns {string} 真实用户的 Home 目录绝对路径
 */
export function getRealUserHome() {
    const sudoUser = process.env.SUDO_USER || '';
    if (sudoUser && sudoUser !== 'root') {
        try {
            const out = execFileSync('dscl', ['.', '-read', `/Users/${sudoUser}`, 'NFSHomeDirectory'], {
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
                timeout: 5000,
            });
            const match = out.match(/NFSHomeDirectory:\s*(.+)/);
            if (match && match[1]) {
                const candidate = match[1].trim();
                if (candidate && fs.existsSync(candidate)) {
                    return candidate;
                }
            }
        } catch {
            // dscl 失败时继续回退
        }
        const fallbackHome = path.join('/Users', sudoUser);
        if (fs.existsSync(fallbackHome)) {
            return fallbackHome;
        }
    }
    return os.homedir();
}

/**
 * 获取 macOS 默认工作目录（`~/Library/Application Support/antigravity-zh`）。
 * 在 `sudo` 环境下自动指向真实用户的 Application Support 目录。
 *
 * @returns {string} 默认工作目录绝对路径
 */
export function resolveDefaultWorkDir() {
    return path.join(getRealUserHome(), 'Library', 'Application Support', 'antigravity-zh');
}

/**
 * 递归将目录或文件的属主修改为指定 UID/GID（对符号链接使用 `lchownSync` 不跟随）。
 *
 * @param {string} targetPath - 目标文件或目录路径
 * @param {number} uid - 目标用户 UID
 * @param {number} gid - 目标用户组 GID
 * @returns {void}
 */
export function chownRecursive(targetPath, uid, gid) {
    if (!fs.existsSync(targetPath)) return;
    const stat = fs.lstatSync(targetPath);
    if (stat.isSymbolicLink()) {
        fs.lchownSync(targetPath, uid, gid);
        return;
    }
    fs.chownSync(targetPath, uid, gid);
    if (stat.isDirectory()) {
        for (const entry of fs.readdirSync(targetPath)) {
            chownRecursive(path.join(targetPath, entry), uid, gid);
        }
    }
}

/**
 * 若当前在 `sudo` 环境下运行，将目标路径属主修正回真实用户（`SUDO_UID:SUDO_GID`）。
 *
 * @param {string} targetPath - 需要修正属主的目录或文件路径
 * @returns {void}
 */
export function fixSudoOwnership(targetPath) {
    const sudo = getSudoOwner();
    if (!sudo.active || !targetPath || !fs.existsSync(targetPath)) return;
    try {
        chownRecursive(targetPath, sudo.uid, sudo.gid);
    } catch {
        // 属主修正失败不中断主流程
    }
}

/**
 * 从标准输入读取一行用户输入。
 *
 * @param {string} promptText - 提示文案
 * @returns {Promise<string>} 用户输入的文本（去除末尾换行）
 */
export function promptLine(promptText) {
    return new Promise((resolve) => {
        const rl = readline.createInterface({
            input: process.stdin,
            output: process.stdout,
        });
        let settled = false;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            rl.close();
            resolve(value);
        };
        rl.on('close', () => finish(''));
        rl.question(promptText, (answer) => finish(answer));
    });
}

/**
 * 打印最终结果提示、按需等待回车并退出进程。
 *
 * @param {boolean} ok - 是否成功
 * @param {string} msg - 结果说明文案
 * @param {boolean} [noPause=false] - 为 true 时跳过按回车等待
 * @returns {Promise<never>} 退出进程，永不返回
 */
export async function done(ok, msg, noPause = false) {
    console.log('');
    logLine(msg, ok ? 'green' : 'red');
    if (!noPause && process.stdin.isTTY) {
        await promptLine('按回车退出');
    }
    process.exit(ok ? 0 : 1);
}

/**
 * 异步休眠指定毫秒数。
 *
 * @param {number} ms - 休眠毫秒数
 * @returns {Promise<void>} 休眠完成后 resolve
 */
export function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 检查指定路径是否为有效的 Antigravity.app 安装目录。
 * 判定标准：存在 `Contents/Resources/bin/language_server`。
 *
 * @param {string} appDir - 候选 `.app` 目录路径
 * @returns {boolean} 是否有效
 */
export function isValidAppDir(appDir) {
    if (!appDir) return false;
    return fs.existsSync(path.join(appDir, 'Contents', 'Resources', 'bin', 'language_server'));
}

/**
 * 查找本机所有已安装的 Antigravity.app 路径（去重）。
 * 查找范围：`/Applications/Antigravity.app`、`~/Applications/Antigravity.app` 以及 Spotlight `mdfind`。
 *
 * @returns {string[]} 已验证有效的安装路径列表
 */
export function getInstallDirs() {
    const candidates = [
        '/Applications/Antigravity.app',
        path.join(getRealUserHome(), 'Applications', 'Antigravity.app'),
    ];

    const currentHomeApp = path.join(os.homedir(), 'Applications', 'Antigravity.app');
    if (!candidates.includes(currentHomeApp)) {
        candidates.push(currentHomeApp);
    }

    try {
        const out = execFileSync(
            'mdfind',
            ["kMDItemCFBundleIdentifier == 'com.google.antigravity'"],
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 },
        );
        for (const rawLine of out.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (line) candidates.push(line);
        }
    } catch {
        // Spotlight 不可用或超时时忽略，继续使用常规路径
    }

    const seen = new Set();
    const result = [];
    for (const raw of candidates) {
        const cleaned = trimTrailingSlashes(raw);
        if (!isValidAppDir(cleaned)) continue;
        let dedupKey = cleaned.toLowerCase();
        try {
            dedupKey = fs.realpathSync(cleaned).toLowerCase();
        } catch {
            // realpath 失败时使用路径小写去重
        }
        if (!seen.has(dedupKey)) {
            seen.add(dedupKey);
            result.push(cleaned);
        }
    }
    return result;
}

/**
 * 在检测到多个 Antigravity 安装目录时，提示用户通过序号选择一个。
 *
 * @param {string[]} dirs - 候选安装目录数组（非空）
 * @param {boolean} [noPause=false] - 失败退出时是否跳过按回车等待
 * @returns {Promise<string>} 用户选中的安装目录路径
 */
export async function selectInstallDir(dirs, noPause = false) {
    if (dirs.length === 1) return dirs[0];
    console.log('');
    logLine('找到多个安装：', 'yellow');
    for (let i = 0; i < dirs.length; i++) {
        console.log(`  [${i + 1}] ${dirs[i]}`);
    }
    const pick = (await promptLine(`请输入序号（1-${dirs.length}）：`)).trim();
    const num = Number.parseInt(pick, 10);
    if (!/^\d+$/.test(pick) || Number.isNaN(num) || num < 1 || num > dirs.length) {
        await done(false, '[失败] 序号无效。', noPause);
    }
    return dirs[num - 1];
}

/**
 * 列出该 `.app` 安装目录下仍在运行的客户端进程（主进程、Helper、language_server）。
 * 会自动排除当前进程 `process.pid`、其子进程树（如触发的 `ps`）以及非客户端自身的父级包装进程，
 * 避免通过 `ELECTRON_RUN_AS_NODE=1 <AppDir>/Contents/MacOS/Antigravity` 启动脚本时误判自己仍在运行。
 *
 * @param {string} appDir - Antigravity.app 安装目录
 * @returns {Array<{ pid: number, ppid: number, args: string }>} 仍在运行的相关进程列表
 */
export function getAppProcesses(appDir) {
    const cleanDir = trimTrailingSlashes(appDir);
    const prefixes = new Set([`${cleanDir}/Contents/`]);
    try {
        const realDir = trimTrailingSlashes(fs.realpathSync(cleanDir));
        prefixes.add(`${realDir}/Contents/`);
    } catch {
        // 无法解析 realpath 时仅使用原路径
    }
    const prefixList = [...prefixes];

    let stdout = '';
    try {
        stdout = execFileSync('ps', ['-axo', 'pid,ppid,args'], {
            encoding: 'utf8',
            maxBuffer: 16 * 1024 * 1024,
            stdio: ['ignore', 'pipe', 'ignore'],
            timeout: 10000,
        });
    } catch {
        return [];
    }

    const procs = [];
    const byPid = new Map();
    const childrenMap = new Map();

    for (const line of stdout.split(/\r?\n/)) {
        const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
        if (!m) continue;
        const pid = Number.parseInt(m[1], 10);
        const ppid = Number.parseInt(m[2], 10);
        const args = m[3];
        const info = { pid, ppid, args };
        procs.push(info);
        byPid.set(pid, info);
        if (!childrenMap.has(ppid)) childrenMap.set(ppid, []);
        childrenMap.get(ppid).push(pid);
    }

    // 排除当前进程及其所有后代进程（含本次调用的 ps 子进程）
    const excludedPids = new Set([process.pid]);
    const queue = [process.pid];
    while (queue.length > 0) {
        const cur = queue.shift();
        const kids = childrenMap.get(cur) || [];
        for (const kid of kids) {
            if (!excludedPids.has(kid)) {
                excludedPids.add(kid);
                queue.push(kid);
            }
        }
    }

    // 排除启动脚本的壳进程祖先（如 bash -c / sudo），但保留真正的客户端父进程（如集成终端）
    let ancestorPid = byPid.get(process.pid)?.ppid;
    const visitedAncestors = new Set([process.pid]);
    while (ancestorPid && !visitedAncestors.has(ancestorPid)) {
        visitedAncestors.add(ancestorPid);
        const ancestor = byPid.get(ancestorPid);
        if (!ancestor) break;
        const isDirectAppBinary = prefixList.some((p) => ancestor.args.startsWith(p));
        if (!isDirectAppBinary) {
            excludedPids.add(ancestor.pid);
        }
        ancestorPid = ancestor.ppid;
    }

    return procs.filter((proc) => {
        if (excludedPids.has(proc.pid)) return false;
        return prefixList.some((p) => proc.args.includes(p));
    });
}

/**
 * 检测并等待指定安装目录下的 Antigravity 进程全部退出。
 *
 * @param {string} appDir - Antigravity.app 安装目录
 * @param {number} [timeoutSec=90] - 最长等待秒数
 * @returns {Promise<boolean>} 客户端是否已在超时前完全退出
 */
export async function waitAppExit(appDir, timeoutSec = 90) {
    if (getAppProcesses(appDir).length === 0) return true;
    console.log('');
    logLine('· 检测到 Antigravity 还在运行（包括菜单栏后台进程与 language_server）。', 'yellow');
    console.log('  请先完全退出 Antigravity（按 Cmd + Q，或在顶部菜单栏图标上退出）。');

    let waited = 0;
    while (waited < timeoutSec) {
        await sleep(3000);
        waited += 3;
        if (getAppProcesses(appDir).length === 0) return true;
        logLine(`  等待客户端退出 … ${waited}s`, 'gray');
    }
    return false;
}

/**
 * 检查 `<AppDir>/Contents/Resources` 目录是否具备读写权限。
 * 若无权限则提示使用 `sudo` 重新运行，并在不改动任何文件的前提下退出。
 *
 * @param {string} resDir - `Contents/Resources` 目录路径
 * @param {string} scriptHint - 提示给用户的建议重跑命令名称
 * @param {boolean} [noPause=false] - 失败退出时是否跳过按回车等待
 * @returns {Promise<void>} 具备写权限时正常返回，否则直接报错退出
 */
export async function ensureResourcesWritable(resDir, scriptHint, noPause = false) {
    try {
        fs.accessSync(resDir, fs.constants.R_OK | fs.constants.W_OK);
    } catch {
        await done(
            false,
            `[失败] 没有权限写入目录：${resDir}\n`
                + '没有改动任何文件。该应用可能由管理员安装，请在终端中使用 sudo 运行，例如：\n'
                + `  sudo ${scriptHint}`,
            noPause,
        );
    }
}

/**
 * 解析 ASAR 归档二进制缓冲区中的 16 字节头与 JSON 索引。
 *
 * @param {Buffer} buf - ASAR 文件完整字节缓冲区
 * @returns {{ header: { files?: Record<string, any> }, base: number }} 解析后的头对象与数据区起始偏移
 */
export function readAsarHeader(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 16) {
        throw new Error('无效的 asar 文件：长度不足 16 字节');
    }
    const headerSize = buf.readUInt32LE(4);
    const jsonLen = buf.readUInt32LE(12);
    const base = 8 + headerSize;
    if (16 + jsonLen > buf.length || base > buf.length) {
        throw new Error('无效的 asar 文件：头部长度超出文件范围');
    }
    const jsonText = buf.toString('utf8', 16, 16 + jsonLen);
    return {
        header: JSON.parse(jsonText),
        base,
    };
}

/**
 * 读取 ASAR 归档内 `package.json` 的 `version` 字段；读取失败返回空字符串。
 *
 * @param {string} asarPath - `.asar` 文件路径
 * @returns {string} 版本号字符串，读取失败时返回 `''`
 */
export function getAsarVersion(asarPath) {
    try {
        const buf = fs.readFileSync(asarPath);
        const { header, base } = readAsarHeader(buf);
        const entry = header?.files?.['package.json'];
        if (!entry || entry.unpacked) return '';
        const offset = Number(entry.offset);
        const size = Number(entry.size);
        if (!Number.isFinite(offset) || !Number.isFinite(size)) return '';
        const text = buf.toString('utf8', base + offset, base + offset + size);
        const pkg = JSON.parse(text);
        return typeof pkg?.version === 'string' ? pkg.version : String(pkg?.version ?? '');
    } catch {
        return '';
    }
}

/**
 * 通过 macOS 自带 `plutil` 读取 `<AppDir>/Contents/Info.plist` 中的客户端版本号。
 * 优先取 `CFBundleShortVersionString`，缺失时回退到 `CFBundleVersion`。
 *
 * @param {string} appDir - Antigravity.app 安装目录
 * @returns {string} 客户端版本号，读取失败时返回 `''`
 */
export function getClientVersion(appDir) {
    try {
        const plistPath = path.join(appDir, 'Contents', 'Info.plist');
        if (!fs.existsSync(plistPath)) return '';
        const jsonOut = execFileSync('plutil', ['-convert', 'json', '-o', '-', plistPath], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
            timeout: 5000,
        });
        const plist = JSON.parse(jsonOut);
        const ver = plist?.CFBundleShortVersionString || plist?.CFBundleVersion || '';
        return String(ver).trim();
    } catch {
        return '';
    }
}

/**
 * 校验客户端版本号是否与备份的 ASAR 版本号匹配（允许修订号前缀匹配如 `2.41.1` 与 `2.41.1.0`）。
 *
 * @param {string} clientVer - 客户端版本号
 * @param {string} backupVer - 备份 ASAR 中的版本号
 * @returns {boolean} 版本是否一致
 */
export function isVersionCompatible(clientVer, backupVer) {
    if (!clientVer || !backupVer) return true;
    return (
        clientVer === backupVer
        || clientVer.startsWith(`${backupVer}.`)
        || clientVer.startsWith(`${backupVer}-`)
        || clientVer.startsWith(`${backupVer}+`)
    );
}

/**
 * 判断 `Contents/Resources/app` 目录是否由本汉化工具（或其旧版）生成。
 *
 * @param {string} dir - 待检测的 `app` 目录路径
 * @returns {boolean} 是否包含本工具的补丁标记
 */
export function isZhAppDir(dir) {
    for (const rel of [path.join('dist', 'languageServer.js'), path.join('dist', 'lsDefaults.js')]) {
        const filePath = path.join(dir, rel);
        try {
            if (fs.existsSync(filePath) && fs.readFileSync(filePath, 'utf8').includes(PATCH_MARKER)) {
                return true;
            }
        } catch {
            // 读取失败按非本工具生成处理
        }
    }
    return false;
}
