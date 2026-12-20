#!/usr/bin/env node
/**
 * Antigravity 简体中文界面安装脚本（macOS 版，纯 Node.js ESM，零外部依赖）。
 * 从客户端自带的 language_server 中抽取官方 Web UI 语言包，打开 i18n 开关，
 * 并在不重签 .app 的前提下通过解包目录注入本机启动参数。
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import {
    PATCH_MARKER,
    done,
    ensureResourcesWritable,
    fixSudoOwnership,
    getAsarVersion,
    getClientVersion,
    getInstallDirs,
    getSudoOwner,
    isVersionCompatible,
    logLine,
    parseCliArgs,
    promptLine,
    readAsarHeader,
    resolveDefaultWorkDir,
    selectInstallDir,
    waitAppExit,
} from './macos-common.mjs';

/** ZIP EOCD（End of Central Directory）签名：PK\x05\x06 */
const ZIP_EOCD_MARKER = Buffer.from([0x50, 0x4b, 0x05, 0x06]);

/** 内嵌中文语言包在二进制中的定位标记 */
const ZH_I18N_MARKER = Buffer.from('i18n/zh-CN.json', 'utf8');

/** 允许的 ZIP 中央目录最大大小（200 MB） */
const MAX_ZIP_CD_SIZE = 200 * 1024 * 1024;

/**
 * 打印安装脚本命令行使用说明。
 *
 * @returns {void}
 */
function printUsage() {
    console.log([
        '用法：node tools/install-zh-mac.mjs [选项]',
        '',
        '选项：',
        '  --app-dir <路径>    指定 Antigravity.app 路径（默认自动查找）',
        '  --work-dir <路径>   指定汉化工作目录（默认 ~/Library/Application Support/antigravity-zh）',
        '  --no-pause          结束时不等待按回车退出',
        '  -h, --help          显示此帮助信息',
    ].join('\n'));
}

/**
 * 在大文件中从指定偏移起按块查找目标字节序列。
 *
 * @param {string} filePath - 待搜索文件路径
 * @param {Buffer} marker - 目标字节序列
 * @param {number} [startAt=0] - 起始字节偏移
 * @param {number} [chunkSize=16777216] - 单次读取块大小（默认 16 MB）
 * @returns {number} 命中位置的字节偏移；未找到返回 -1
 */
function findMarker(filePath, marker, startAt = 0, chunkSize = 16 * 1024 * 1024) {
    const fd = fs.openSync(filePath, 'r');
    try {
        const { size } = fs.fstatSync(fd);
        if (startAt >= size || marker.length === 0) return -1;

        const overlap = Math.max(0, marker.length - 1);
        const readBuf = Buffer.allocUnsafe(chunkSize);
        let carry = Buffer.alloc(0);
        let pos = startAt;

        while (pos < size) {
            const bytesRead = fs.readSync(fd, readBuf, 0, readBuf.length, pos);
            if (bytesRead <= 0) break;

            const current = readBuf.subarray(0, bytesRead);
            const combined = carry.length > 0 ? Buffer.concat([carry, current]) : current;
            const idx = combined.indexOf(marker);
            if (idx >= 0) {
                return pos - carry.length + idx;
            }

            if (overlap > 0) {
                const tailLen = Math.min(overlap, combined.length);
                carry = Buffer.from(combined.subarray(combined.length - tailLen));
            }
            pos += bytesRead;
        }
        return -1;
    } finally {
        fs.closeSync(fd);
    }
}

/**
 * 从文件指定偏移读取固定字节数。
 *
 * @param {string} filePath - 文件路径
 * @param {number} offset - 起始偏移
 * @param {number} count - 读取字节数
 * @returns {Buffer|null} 读取到的缓冲区；长度不足时返回 null
 */
function readAt(filePath, offset, count) {
    if (offset < 0 || count <= 0) return null;
    const fd = fs.openSync(filePath, 'r');
    try {
        const buf = Buffer.allocUnsafe(count);
        const bytesRead = fs.readSync(fd, buf, 0, count, offset);
        if (bytesRead < count) return null;
        return buf;
    } finally {
        fs.closeSync(fd);
    }
}

/**
 * 将源文件中 `[offset, offset + count)` 区间按块复制到目标文件。
 *
 * @param {string} srcPath - 源文件路径
 * @param {number} offset - 起始偏移
 * @param {number} count - 复制字节数
 * @param {string} destPath - 目标文件路径
 * @returns {void}
 */
function copyRange(srcPath, offset, count, destPath) {
    const inFd = fs.openSync(srcPath, 'r');
    let outFd = -1;
    try {
        outFd = fs.openSync(destPath, 'w');
        const buf = Buffer.allocUnsafe(1024 * 1024);
        let pos = offset;
        let left = count;
        while (left > 0) {
            const want = Math.min(buf.length, left);
            const n = fs.readSync(inFd, buf, 0, want, pos);
            if (n <= 0) break;
            fs.writeSync(outFd, buf, 0, n);
            pos += n;
            left -= n;
        }
    } finally {
        if (outFd >= 0) fs.closeSync(outFd);
        fs.closeSync(inFd);
    }
}

/**
 * 在 `language_server` 二进制中定位内嵌 Web UI 的 ZIP 边界 `[start, end)`。
 * 定位到 `i18n/zh-CN.json` 后从 `i18nPos` 向后扫描 EOCD，校验目录条目、大小、注释长度及起始 PK 签名。
 *
 * @param {string} lsBinPath - `language_server` 二进制路径
 * @returns {{ foundI18n: boolean, zipStart: number, zipEnd: number }} 定位结果
 */
function locateEmbeddedWebUiZip(lsBinPath) {
    const i18nPos = findMarker(lsBinPath, ZH_I18N_MARKER, 0);
    if (i18nPos < 0) {
        return { foundI18n: false, zipStart: -1, zipEnd: -1 };
    }

    const fileSize = fs.statSync(lsBinPath).size;
    let searchFrom = i18nPos;

    while (true) {
        const p = findMarker(lsBinPath, ZIP_EOCD_MARKER, searchFrom);
        if (p < 0) break;

        const tail = readAt(lsBinPath, p, 22);
        if (tail) {
            const entries = tail.readUInt16LE(10);
            const cdSize = tail.readUInt32LE(12);
            const cdOff = tail.readUInt32LE(16);
            const commentLen = tail.readUInt16LE(20);

            if (entries > 0 && cdSize > 0 && cdSize < MAX_ZIP_CD_SIZE) {
                const start = p - cdSize - cdOff;
                const end = p + 22 + commentLen;
                if (start >= 0 && start < i18nPos && i18nPos < end && end <= fileSize) {
                    const sig = readAt(lsBinPath, start, 4);
                    if (sig && sig[0] === 0x50 && sig[1] === 0x4b) {
                        return { foundI18n: true, zipStart: start, zipEnd: end };
                    }
                }
            }
        }
        searchFrom = p + 4;
    }

    return { foundI18n: true, zipStart: -1, zipEnd: -1 };
}

/**
 * 在包含 `appConfigLocale:` 的对象字面量中查找顶层 `enabled` 与 `appConfigLocale` 属性位置。
 * 字符串状态机同时跳过单引号、双引号与反引号（含反斜杠转义）。
 *
 * @param {string} text - `main.js` 源码全文
 * @param {number} idx - `appConfigLocale:` 的命中偏移
 * @returns {{ open: number, valStart: number, valEnd: number, currentVal: string, appConfigLocaleVal: string }|null} 解析结果
 */
function findI18nObjectMatch(text, idx) {
    // 向前找到这段对象字面量的起始 '{'
    let depth = 0;
    let open = -1;
    for (let i = idx - 1; i >= 0; i--) {
        const ch = text[i];
        if (ch === '}') {
            depth++;
        } else if (ch === '{') {
            if (depth === 0) {
                open = i;
                break;
            }
            depth--;
        }
    }
    if (open < 0) return null;

    // 向后找到匹配的 '}'（正确跳过 ', ", ` 字符串及反斜杠转义）
    let p = 0;
    let b = 0;
    let cD = 0;
    let inStr = false;
    let quote = '';
    let close = -1;
    for (let i = open + 1; i < text.length; i++) {
        const ch = text[i];
        if (inStr) {
            if (ch === '\\') {
                i++;
            } else if (ch === quote) {
                inStr = false;
            }
            continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') {
            inStr = true;
            quote = ch;
            continue;
        }
        if (ch === '(') { p++; continue; }
        if (ch === ')') { p--; continue; }
        if (ch === '[') { b++; continue; }
        if (ch === ']') { b--; continue; }
        if (ch === '{') { cD++; continue; }
        if (ch === '}') {
            if (p === 0 && b === 0 && cD === 0) {
                close = i;
                break;
            }
            cD--;
        }
    }
    if (close < 0) return null;

    const obj = text.slice(open + 1, close);

    // 在对象字面量顶层查找 enabled 与 appConfigLocale 属性
    let start = 0;
    p = 0;
    b = 0;
    cD = 0;
    inStr = false;
    quote = '';
    let valStart = -1;
    let valEnd = -1;
    let appConfigLocaleVal = null;

    for (let i = 0; i <= obj.length; i++) {
        const atEnd = i === obj.length;
        let ch = '';
        if (!atEnd) {
            ch = obj[i];
            if (inStr) {
                if (ch === '\\') {
                    i++;
                } else if (ch === quote) {
                    inStr = false;
                }
                continue;
            }
            if (ch === '"' || ch === "'" || ch === '`') {
                inStr = true;
                quote = ch;
                continue;
            }
            if (ch === '(') { p++; continue; }
            if (ch === ')') { p--; continue; }
            if (ch === '[') { b++; continue; }
            if (ch === ']') { b--; continue; }
            if (ch === '{') { cD++; continue; }
            if (ch === '}') { cD--; continue; }
        }

        if (atEnd || (ch === ',' && p === 0 && b === 0 && cD === 0)) {
            const seg = obj.slice(start, i);
            const ci = seg.indexOf(':');
            if (ci >= 0) {
                const key = seg.slice(0, ci).trim();
                if (key === 'enabled') {
                    valStart = start + ci + 1;
                    valEnd = i;
                } else if (key === 'appConfigLocale') {
                    appConfigLocaleVal = seg.slice(ci + 1).trim();
                }
            }
            start = i + 1;
        }
    }

    if (valStart < 0 || appConfigLocaleVal === null) return null;
    return {
        open,
        valStart,
        valEnd,
        currentVal: obj.slice(valStart, valEnd).trim(),
        appConfigLocaleVal,
    };
}

/**
 * 打开 Web UI `main.js` 中的官方 i18n 开关。
 * 遍历所有 `appConfigLocale:` 命中处（2.42.0 起内部辅助对象也包含该键，但不含 `enabled`），
 * 定位同时包含顶层 `enabled` 与 `appConfigLocale` 属性的配置对象并将 `enabled` 改为 `!0`。
 *
 * @param {string} mainJsPath - 解压后的 `main.js` 路径
 * @returns {'notfound'|'already'|'patched'} 处理结果状态
 */
function setI18nEnabled(mainJsPath) {
    const text = fs.readFileSync(mainJsPath, 'utf8');
    const needle = 'appConfigLocale:';
    const seenOpens = new Set();
    let candidates = [];
    let searchFrom = 0;

    while (true) {
        const idx = text.indexOf(needle, searchFrom);
        if (idx < 0) break;
        const match = findI18nObjectMatch(text, idx);
        if (match && !seenOpens.has(match.open)) {
            seenOpens.add(match.open);
            candidates.push(match);
        }
        searchFrom = idx + needle.length;
    }

    if (candidates.length > 1) {
        candidates = candidates.filter((c) => c.appConfigLocaleVal.includes('__APP_CONFIG__'));
    }
    if (candidates.length !== 1) return 'notfound';

    const target = candidates[0];
    if (target.currentVal === '!0') return 'already';

    const absStart = target.open + 1 + target.valStart;
    const absEnd = target.open + 1 + target.valEnd;
    const updated = `${text.slice(0, absStart)}!0${text.slice(absEnd)}`;
    fs.writeFileSync(mainJsPath, updated, 'utf8');
    return 'patched';
}

/**
 * 将 `app.asar` 解包到目标目录，保留可执行权限（`executable: true` -> `0o755`）及 `link` 符号链接条目。
 *
 * @param {string} asarPath - 源 `app.asar` 路径
 * @param {string} outDir - 解包输出目录
 * @returns {number} 解包的文件与符号链接总数
 */
function expandAsar(asarPath, outDir) {
    const buf = fs.readFileSync(asarPath);
    const { header, base } = readAsarHeader(buf);
    const resolvedOutDir = path.resolve(outDir);

    const stack = [{ node: header, dir: resolvedOutDir }];
    let count = 0;

    while (stack.length > 0) {
        const cur = stack.pop();
        fs.mkdirSync(cur.dir, { recursive: true });

        const files = cur.node?.files;
        if (!files || typeof files !== 'object') continue;

        for (const [name, entry] of Object.entries(files)) {
            const target = path.join(cur.dir, name);
            if (!target.startsWith(`${resolvedOutDir}${path.sep}`)) {
                throw new Error(`非法 asar 条目路径：${name}`);
            }

            if (entry && typeof entry.files === 'object') {
                stack.push({ node: entry, dir: target });
                continue;
            }
            if (entry?.unpacked) {
                continue;
            }
            if (typeof entry?.link === 'string') {
                const linkAbs = path.resolve(resolvedOutDir, entry.link);
                if (!linkAbs.startsWith(`${resolvedOutDir}${path.sep}`) && linkAbs !== resolvedOutDir) {
                    throw new Error(`非法 asar 符号链接目标：${entry.link}`);
                }
                const relLink = path.relative(path.dirname(target), linkAbs);
                fs.rmSync(target, { force: true });
                fs.symlinkSync(relLink, target);
                count++;
                continue;
            }

            const size = Number(entry?.size ?? 0);
            const offset = Number(entry?.offset ?? 0);
            if (size === 0) {
                fs.writeFileSync(target, Buffer.alloc(0));
            } else {
                const start = base + offset;
                const end = start + size;
                if (start < base || end > buf.length) {
                    throw new Error(`asar 条目越界：${name}`);
                }
                fs.writeFileSync(target, buf.subarray(start, end));
            }
            if (entry?.executable === true) {
                fs.chmodSync(target, 0o755);
            }
            count++;
        }
    }

    return count;
}

/**
 * 向解包后的 `dist/languageServer.js` 插入本机启动参数补丁（`--locale zh-CN --web_bundle_path`）。
 * 仅对本机直接启动生效，跳过 WSL 与远程 SSH 场景。
 *
 * @param {string} distDir - `staging/dist` 目录路径
 * @param {string} webUiPath - 已抽取的 Web UI 目录路径
 * @returns {'notfound'|'already'|'patched'} 补丁执行状态
 */
function addLsArgsPatch(distDir, webUiPath) {
    const filePath = path.join(distDir, 'languageServer.js');
    if (!fs.existsSync(filePath)) return 'notfound';

    const text = fs.readFileSync(filePath, 'utf8');
    if (text.includes(PATCH_MARKER)) return 'already';

    const anchors = [...text.matchAll(/^([ \t]*)let spawnCmd = exports\.LS_BINARY;/gm)];
    if (anchors.length !== 1) return 'notfound';
    if (!/const\s*\{[^}]*\bwsl\b[^}]*\}\s*=\s*options/.test(text)) return 'notfound';
    if (!/^\s*const args = \[/m.test(text)) return 'notfound';

    const indent = anchors[0][1];
    const anchorIndex = anchors[0].index;
    const jsPath = JSON.stringify(webUiPath);

    const lines = [
        `/* ${PATCH_MARKER}: 由「Antigravity 简体中文界面」安装脚本插入，卸载时随 app 目录一起删除 */`,
        'if (!wsl) {',
        '    try {',
        `        const zhWebUi = ${jsPath};`,
        "        if (require('fs').existsSync(require('path').join(zhWebUi, 'index.html'))) {",
        "            args.push('--locale', 'zh-CN', '--web_bundle_path', zhWebUi);",
        '        }',
        '    }',
        '    catch (e) { /* 失败就保持原样 */ }',
        '}',
    ];
    const block = `${lines.map((line) => `${indent}${line}`).join('\n')}\n`;
    const updated = text.slice(0, anchorIndex) + block + text.slice(anchorIndex);
    fs.writeFileSync(filePath, updated, 'utf8');
    return 'patched';
}

/**
 * 安全删除给定的一组临时目录（静默忽略不存在或删除异常）。
 *
 * @param {string[]} dirs - 待清理目录列表
 * @returns {void}
 */
function cleanupStagingDirs(dirs) {
    for (const dir of dirs) {
        try {
            if (fs.existsSync(dir)) {
                fs.rmSync(dir, { recursive: true, force: true });
            }
        } catch {
            // 清理临时目录失败不掩盖主错误
        }
    }
}

/**
 * 执行 macOS 简体中文界面安装主流程。
 *
 * @returns {Promise<void>} 完成后以退出码 0 结束进程
 */
async function main() {
    const rawArgs = process.argv.slice(2);
    const fallbackNoPause = rawArgs.includes('--no-pause');

    let cli;
    try {
        cli = parseCliArgs(rawArgs);
    } catch (err) {
        await done(false, `[失败] ${err.message}`, fallbackNoPause);
    }

    if (cli.help) {
        printUsage();
        process.exit(0);
    }

    const noPause = cli.noPause;
    const workDir = cli.workDir || resolveDefaultWorkDir();
    const shouldFixSudoOwner = !cli.workDirExplicit && getSudoOwner().active;
    const webUiDir = path.join(workDir, 'webui');
    const webUiStaging = path.join(workDir, 'webui.new');
    const webUiOld = path.join(workDir, 'webui.old');

    console.log('');
    logLine('=========================================', 'cyan');
    logLine('  Antigravity 简体中文界面（安装 - macOS）', 'cyan');
    logLine('  使用客户端自带的官方中文语言包', 'cyan');
    logLine('=========================================', 'cyan');
    console.log('');

    // ---------- 1. 找安装目录 ----------
    console.log('· 查找 Antigravity 安装位置 …');
    let appDir = cli.appDir;
    if (!appDir) {
        const dirs = getInstallDirs();
        if (dirs.length === 0) {
            await done(false, '[失败] 没找到 Antigravity。请确认已安装桌面客户端（不是浏览器版），或使用 --app-dir 指定路径。', noPause);
        }
        appDir = await selectInstallDir(dirs, noPause);
    }

    const resDir = path.join(appDir, 'Contents', 'Resources');
    const asarPath = path.join(resDir, 'app.asar');
    const asarSaved = path.join(resDir, 'app.asar.orig-zh');
    const unpackDir = path.join(resDir, 'app');
    const stagingDir = path.join(resDir, 'app.zh-staging');
    const oldAppDir = path.join(resDir, 'app.zh-old');
    const unpackedDir = path.join(resDir, 'app.asar.unpacked');
    const lsBin = path.join(resDir, 'bin', 'language_server');

    if (!fs.existsSync(lsBin)) {
        await done(false, `[失败] 安装目录不完整：${appDir}`, noPause);
    }
    logLine(`  安装目录：${appDir}`, 'gray');

    // ---------- 1.5 检查写权限（不改动任何文件） ----------
    await ensureResourcesWritable(resDir, './macOS一键安装中文.command', noPause);

    // ---------- 2. 让用户先退出客户端 ----------
    if (!(await waitAppExit(appDir))) {
        await done(
            false,
            '[失败] 客户端还没退出，文件被占用。请先完全退出 Antigravity（按 Cmd + Q，或在顶部菜单栏图标上退出）后重试。',
            noPause,
        );
    }

    // ---------- 3. 先做只读检查：这版本支持吗 ----------
    console.log('· 检查客户端是否支持中文语言包 …');
    const helpRes = spawnSync(lsBin, ['--help'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 15000,
    });
    const helpText = `${helpRes.stdout || ''}\n${helpRes.stderr || ''}`;
    if (!/^\s*-{1,2}locale=/m.test(helpText) || !/^\s*-{1,2}web_bundle_path=/m.test(helpText)) {
        await done(
            false,
            '[失败] 这个 Antigravity 版本不支持所需参数，为避免把客户端改坏，已停止（没有改动任何文件）。\n\n'
                + '常见原因：版本太新或太旧。请把客户端版本号反馈给发布者。',
            noPause,
        );
    }
    logLine('  参数支持：OK', 'gray');

    // 客户端同时存在 app.asar 和 app 目录时加载的是 app.asar：
    //   有 app.asar           -> 当前版本原件（首次安装，或客户端已更新）
    //   只有 app.asar.orig-zh -> 之前装过汉化，用这份备份重新生成
    let fromBackup = false;
    let sourceAsar = '';
    if (fs.existsSync(asarPath)) {
        sourceAsar = asarPath;
    } else if (fs.existsSync(asarSaved)) {
        sourceAsar = asarSaved;
        fromBackup = true;
        const bkVer = getAsarVersion(asarSaved);
        const clientVer = getClientVersion(appDir);
        if (bkVer && clientVer && !isVersionCompatible(clientVer, bkVer)) {
            await done(
                false,
                `[失败] 备份的 app.asar（${bkVer}）和当前客户端（${clientVer}）版本不一致，没有改动任何文件。请重新安装 Antigravity 后再运行本脚本。`,
                noPause,
            );
        }
    } else {
        await done(false, '[失败] 安装目录里既没有 app.asar 也没有它的备份，无法继续。请重新安装 Antigravity。', noPause);
    }

    const removeStaging = () => cleanupStagingDirs([stagingDir, webUiStaging]);

    // ---------- 4. 从客户端里抽出官方 Web UI（先放到临时目录） ----------
    console.log('· 从客户端中抽取官方界面资源 …');
    const zipInfo = locateEmbeddedWebUiZip(lsBin);
    if (!zipInfo.foundI18n) {
        await done(false, '[失败] 这个版本没有自带简体中文语言包，无法汉化（没有改动任何文件）。', noPause);
    }
    if (zipInfo.zipStart < 0 || zipInfo.zipEnd <= zipInfo.zipStart) {
        await done(false, '[失败] 没能定位界面资源包（没有改动任何文件）。', noPause);
    }

    fs.mkdirSync(workDir, { recursive: true });
    const zipPath = path.join(workDir, 'webui.zip');
    try {
        copyRange(lsBin, zipInfo.zipStart, zipInfo.zipEnd - zipInfo.zipStart, zipPath);
        if (fs.existsSync(webUiStaging)) {
            fs.rmSync(webUiStaging, { recursive: true, force: true });
        }
        fs.mkdirSync(webUiStaging, { recursive: true });
        execFileSync('unzip', ['-oq', zipPath, '-d', webUiStaging], {
            stdio: ['ignore', 'pipe', 'pipe'],
            timeout: 60000,
        });
    } catch (err) {
        removeStaging();
        await done(false, `[失败] 解压界面资源包失败：${err.message}\n没有改动客户端。`, noPause);
    } finally {
        fs.rmSync(zipPath, { force: true });
    }

    for (const need of ['index.html', 'main.js', path.join('i18n', 'zh-CN.json')]) {
        if (!fs.existsSync(path.join(webUiStaging, need))) {
            removeStaging();
            await done(false, `[失败] 抽取结果不完整（缺少 ${need}），没有改动客户端。`, noPause);
        }
    }
    logLine('  界面资源：OK', 'gray');

    // ---------- 5. 打开 i18n 开关 ----------
    console.log('· 打开官方语言包开关 …');
    const i18nStatus = setI18nEnabled(path.join(webUiStaging, 'main.js'));
    if (i18nStatus === 'notfound') {
        removeStaging();
        await done(
            false,
            '[失败] 这个版本的界面脚本结构变了，找不到语言开关，已停止（没有改动客户端）。\n\n'
                + '这通常意味着客户端版本较新，需要更新汉化脚本。',
            noPause,
        );
    }
    logLine(`  main.js：${i18nStatus === 'already' ? '已开启' : '已修改'}`, 'gray');

    // ---------- 6. 在临时目录里生成打好补丁的 app ----------
    console.log('· 生成中文版客户端文件 …');
    try {
        if (fs.existsSync(stagingDir)) {
            fs.rmSync(stagingDir, { recursive: true, force: true });
        }
        const extractedCount = expandAsar(sourceAsar, stagingDir);
        logLine(`  解包 ${extractedCount} 个文件`, 'gray');
        if (fs.existsSync(unpackedDir)) {
            fs.cpSync(unpackedDir, stagingDir, {
                recursive: true,
                verbatimSymlinks: true,
                force: true,
                preserveTimestamps: true,
            });
        }
    } catch (err) {
        removeStaging();
        await done(false, `[失败] 解包 app.asar 出错：${err.message}\n没有改动客户端。`, noPause);
    }

    const patchStatus = addLsArgsPatch(path.join(stagingDir, 'dist'), webUiDir);
    if (patchStatus !== 'patched') {
        removeStaging();
        await done(
            false,
            '[失败] 这个版本启动 language_server 的代码结构变了，找不到插入点，已停止（没有改动客户端）。\n\n'
                + '这通常意味着客户端版本较新，需要更新汉化脚本。',
            noPause,
        );
    }
    logLine('  language_server 参数：已插入（仅本机，不含 WSL / 远程 SSH）', 'gray');

    for (const need of [
        'package.json',
        path.join('dist', 'main.js'),
        path.join('dist', 'languageServer.js'),
        path.join('dist', 'lsDefaults.js'),
    ]) {
        if (!fs.existsSync(path.join(stagingDir, need))) {
            removeStaging();
            await done(false, `[失败] 解包结果不完整（缺少 ${need}），没有改动客户端。`, noPause);
        }
    }

    // ---------- 7. 切换：到这一步才真正改动客户端 ----------
    // 顺序保证任何一步失败时客户端都还能启动：
    //   先放好 app 目录，最后才把 app.asar 挪成备份（挪走之前客户端仍加载 app.asar）。
    //   严禁对 .app 执行 codesign 重签。
    console.log('· 应用改动 …');

    if (fs.existsSync(webUiOld)) {
        fs.rmSync(webUiOld, { recursive: true, force: true });
    }
    let movedOldWebUi = false;
    if (fs.existsSync(webUiDir)) {
        fs.renameSync(webUiDir, webUiOld);
        movedOldWebUi = true;
    }
    try {
        fs.renameSync(webUiStaging, webUiDir);
    } catch (err) {
        if (movedOldWebUi && fs.existsSync(webUiOld) && !fs.existsSync(webUiDir)) {
            try {
                fs.renameSync(webUiOld, webUiDir);
            } catch {
                // 回滚失败则保留原错误提示
            }
        }
        removeStaging();
        await done(false, `[失败] 无法写入界面资源目录：${err.message}\n客户端没有被改动。`, noPause);
    }
    if (fs.existsSync(webUiOld)) {
        try {
            fs.rmSync(webUiOld, { recursive: true, force: true });
        } catch {
            // 清理旧 webui 失败不影响运行
        }
    }
    if (shouldFixSudoOwner) {
        fixSudoOwnership(workDir);
    }

    let movedOldApp = false;
    try {
        if (fs.existsSync(oldAppDir)) {
            fs.rmSync(oldAppDir, { recursive: true, force: true });
        }
        if (fs.existsSync(unpackDir)) {
            fs.renameSync(unpackDir, oldAppDir);
            movedOldApp = true;
        }
        fs.renameSync(stagingDir, unpackDir);
    } catch (err) {
        if (movedOldApp && fs.existsSync(oldAppDir) && !fs.existsSync(unpackDir)) {
            try {
                fs.renameSync(oldAppDir, unpackDir);
            } catch {
                // 尽力恢复旧目录
            }
        }
        removeStaging();
        await done(
            false,
            `[失败] 无法替换 Contents/Resources/app 目录：${err.message}\n已恢复到运行脚本之前的状态。请确认客户端已完全退出后重试。`,
            noPause,
        );
    }

    if (!fromBackup) {
        try {
            // 每次都用当前的 app.asar 覆盖旧备份，保证备份和客户端版本一致
            if (fs.existsSync(asarSaved)) {
                fs.rmSync(asarSaved, { force: true });
            }
            fs.renameSync(asarPath, asarSaved);
        } catch (err) {
            await done(
                false,
                `[失败] 无法把 app.asar 改名为备份：${err.message}\n客户端仍可正常使用（英文界面）。请确认客户端已完全退出后重试。`,
                noPause,
            );
        }
    }

    if (fs.existsSync(oldAppDir)) {
        try {
            fs.rmSync(oldAppDir, { recursive: true, force: true });
        } catch {
            // 清理旧 app 目录失败不影响使用
        }
    }

    console.log('');
    logLine('安装完成，现在打开 Antigravity 就是中文界面。', 'green');
    logLine('（请勿对 Antigravity.app 执行 codesign 重签，以免影响钥匙串与系统隐私权限。）', 'gray');
    logLine('（客户端自动更新可能受应用签名影响；若更新异常或更新后变回英文，可先运行卸载脚本还原，或重新运行安装脚本。）', 'gray');
    logLine(`工作目录：${workDir}`, 'gray');
    if (!noPause && process.stdin.isTTY) {
        await promptLine('按回车退出');
    }
    process.exit(0);
}

main().catch(async (err) => {
    const noPause = process.argv.slice(2).includes('--no-pause');
    await done(false, `[失败] 发生未预期错误：${err?.message || err}`, noPause);
});
