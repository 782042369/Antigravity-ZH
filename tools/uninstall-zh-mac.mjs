#!/usr/bin/env node
/**
 * Antigravity 简体中文界面卸载还原脚本（macOS 版，纯 Node.js ESM，零外部依赖）。
 * 安全还原原始 app.asar，清理本工具生成的解包目录与工作目录。
 */

import fs from 'node:fs';
import path from 'node:path';
import {
    done,
    ensureResourcesWritable,
    getAsarVersion,
    getClientVersion,
    getInstallDirs,
    isVersionCompatible,
    isZhAppDir,
    logLine,
    parseCliArgs,
    resolveDefaultWorkDir,
    selectInstallDir,
    waitAppExit,
} from './macos-common.mjs';

/**
 * 打印卸载脚本命令行使用说明。
 *
 * @returns {void}
 */
function printUsage() {
    console.log([
        '用法：node tools/uninstall-zh-mac.mjs [选项]',
        '',
        '选项：',
        '  --app-dir <路径>    指定 Antigravity.app 路径（默认自动查找已汉化的安装）',
        '  --work-dir <路径>   指定汉化工作目录（默认 ~/Library/Application Support/antigravity-zh）',
        '  --no-pause          结束时不等待按回车退出',
        '  -h, --help          显示此帮助信息',
    ].join('\n'));
}

/**
 * 检查指定 `.app` 安装目录是否包含本汉化工具（或旧版）留下的痕迹。
 *
 * @param {string} appDir - Antigravity.app 安装目录
 * @returns {boolean} 是否存在汉化痕迹
 */
function hasZhTraces(appDir) {
    const resDir = path.join(appDir, 'Contents', 'Resources');
    for (const name of ['app.asar.orig-zh', 'app.asar.disabled-i18npatch', 'app.zh-staging', 'app.zh-old']) {
        if (fs.existsSync(path.join(resDir, name))) return true;
    }
    const unpackDir = path.join(resDir, 'app');
    return fs.existsSync(unpackDir) && isZhAppDir(unpackDir);
}

/**
 * 安全删除文件或目录（静默忽略删除错误）。
 *
 * @param {string} targetPath - 待删除的文件或目录路径
 * @returns {void}
 */
function removeQuietly(targetPath) {
    try {
        if (fs.existsSync(targetPath)) {
            fs.rmSync(targetPath, { recursive: true, force: true });
        }
    } catch {
        // 清理失败不阻断后续流程
    }
}

/**
 * 执行 macOS 简体中文界面卸载还原主流程。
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

    console.log('');
    logLine('=========================================', 'cyan');
    logLine('  Antigravity 简体中文界面（卸载还原 - macOS）', 'cyan');
    logLine('=========================================', 'cyan');
    console.log('');

    let appDir = cli.appDir;
    if (!appDir) {
        const dirs = getInstallDirs();
        if (dirs.length === 0) {
            await done(false, '[失败] 没找到 Antigravity 安装目录。', noPause);
        }
        const patched = dirs.filter((dir) => hasZhTraces(dir));
        if (patched.length === 0) {
            removeQuietly(workDir);
            await done(true, '没有发现汉化改动，客户端已经是官方原样，无需还原。', noPause);
        }
        appDir = await selectInstallDir(patched, noPause);
    }

    const resDir = path.join(appDir, 'Contents', 'Resources');
    const asarPath = path.join(resDir, 'app.asar');
    const asarSaved = path.join(resDir, 'app.asar.orig-zh');
    const asarOld = path.join(resDir, 'app.asar.disabled-i18npatch');
    const unpackDir = path.join(resDir, 'app');
    const stagingDir = path.join(resDir, 'app.zh-staging');
    const oldAppDir = path.join(resDir, 'app.zh-old');

    if (!fs.existsSync(resDir)) {
        await done(false, `[失败] 安装目录不完整：${appDir}`, noPause);
    }

    logLine(`· 安装目录：${appDir}`, 'gray');

    // 写权限检查（不改动任何文件）
    await ensureResourcesWritable(resDir, './macOS卸载-恢复英文.command', noPause);

    // 等待客户端完全退出
    if (!(await waitAppExit(appDir))) {
        await done(
            false,
            '[失败] 客户端未退出，文件被占用。请先完全退出 Antigravity（按 Cmd + Q，或在顶部菜单栏图标上退出）后重试。',
            noPause,
        );
    }

    if (fs.existsSync(asarPath)) {
        // 有 app.asar 时客户端加载的就是它（首次安装中断，或客户端更新过），
        // 留着它，清掉本工具留下的东西。旧备份属于旧版本，不能拿来覆盖。
        logLine('· 当前 app.asar 是客户端原件，保留', 'gray');
        for (const bk of [asarSaved, asarOld]) {
            if (fs.existsSync(bk)) {
                fs.rmSync(bk, { force: true });
                logLine(`· 已删除过期备份 ${path.basename(bk)}`, 'gray');
            }
        }
        if (fs.existsSync(unpackDir)) {
            if (isZhAppDir(unpackDir)) {
                fs.rmSync(unpackDir, { recursive: true, force: true });
                logLine('· 已删除解包目录 Contents/Resources/app', 'gray');
            } else {
                logLine('· Contents/Resources/app 不是本工具生成的，未删除（客户端不会加载它）', 'yellow');
            }
        }
    } else {
        let backup = null;
        if (fs.existsSync(asarSaved)) {
            backup = asarSaved;
        } else if (fs.existsSync(asarOld)) {
            backup = asarOld;
        }
        if (!backup) {
            await done(false, '[失败] 没找到可恢复的 app.asar，客户端可能不完整，请重新安装 Antigravity。', noPause);
        }

        const bkVer = getAsarVersion(backup);
        const clientVer = getClientVersion(appDir);
        if (bkVer && clientVer && !isVersionCompatible(clientVer, bkVer)) {
            logLine(
                `· 注意：备份的 app.asar 版本（${bkVer}）和客户端（${clientVer}）不一致，还原后如有异常请重新安装 Antigravity。`,
                'yellow',
            );
        }

        // 先把 app.asar 放回去，再删 app 目录：中途失败客户端也还能启动
        fs.renameSync(backup, asarPath);
        logLine('· 已恢复原始 app.asar', 'gray');

        if (backup === asarSaved && fs.existsSync(asarOld)) {
            fs.rmSync(asarOld, { force: true });
            logLine(`· 已删除旧版备份 ${path.basename(asarOld)}`, 'gray');
        }

        if (fs.existsSync(unpackDir)) {
            fs.rmSync(unpackDir, { recursive: true, force: true });
            logLine('· 已删除解包目录 Contents/Resources/app', 'gray');
        }
    }

    removeQuietly(stagingDir);
    removeQuietly(oldAppDir);

    if (fs.existsSync(workDir)) {
        removeQuietly(workDir);
        logLine('· 已清理汉化工作目录', 'gray');
    }

    await done(true, '已还原为官方英文界面，重新打开 Antigravity 即可。', noPause);
}

main().catch(async (err) => {
    const noPause = process.argv.slice(2).includes('--no-pause');
    await done(false, `[失败] 发生未预期错误：${err?.message || err}`, noPause);
});
