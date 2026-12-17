param(
    [string]$AppDir = '',
    [string]$WorkDir = '',
    [switch]$NoPause
)

$ErrorActionPreference = 'Stop'
$Host.UI.RawUI.WindowTitle = 'Antigravity 简体中文界面 - 卸载'

. (Join-Path $PSScriptRoot 'common.ps1')

if (-not $WorkDir) { $WorkDir = Join-Path $env:LOCALAPPDATA 'antigravity-zh' }

Write-Host ''
Write-Host '=========================================' -ForegroundColor Cyan
Write-Host '  Antigravity 简体中文界面（卸载还原）' -ForegroundColor Cyan
Write-Host '=========================================' -ForegroundColor Cyan
Write-Host ''

function Test-ZhTraces {
    param([string]$Dir)
    $res = Join-Path $Dir 'resources'
    foreach ($name in @('app.asar.orig-zh', 'app.asar.disabled-i18npatch', 'app.zh-staging', 'app.zh-old')) {
        if (Test-Path (Join-Path $res $name)) { return $true }
    }
    $app = Join-Path $res 'app'
    return ((Test-Path $app) -and (Test-ZhAppDir $app))
}

if (-not $AppDir) {
    $dirs = @(Get-InstallDirs)
    if ($dirs.Count -eq 0) { Done $false '[失败] 没找到 Antigravity 安装目录。' }
    $patched = @($dirs | Where-Object { Test-ZhTraces $_ })
    if ($patched.Count -eq 0) {
        if (Test-Path $WorkDir) { Remove-Item $WorkDir -Recurse -Force -ErrorAction SilentlyContinue }
        Done $true '没有发现汉化改动，客户端已经是官方原样，无需还原。'
    }
    $AppDir = Select-InstallDir $patched
}

$AppDir = $AppDir.Trim().Trim('"').Trim().TrimEnd('\')
$ResDir     = Join-Path $AppDir 'resources'
$AsarPath   = Join-Path $ResDir 'app.asar'
$AsarSaved  = Join-Path $ResDir 'app.asar.orig-zh'
$AsarOld    = Join-Path $ResDir 'app.asar.disabled-i18npatch'
$UnpackDir  = Join-Path $ResDir 'app'
$StagingDir = Join-Path $ResDir 'app.zh-staging'
$OldAppDir  = Join-Path $ResDir 'app.zh-old'

Write-Host ("· 安装目录：{0}" -f $AppDir) -ForegroundColor DarkGray

if (-not (Wait-AppExit $AppDir)) {
    Done $false '[失败] 客户端未退出，文件被占用。退出后重新双击本脚本。'
}

if (Test-Path $AsarPath) {
    # 有 app.asar 时客户端加载的就是它（首次安装中断，或客户端更新过），
    # 留着它，清掉本工具留下的东西。旧备份属于旧版本，不能拿来覆盖。
    Write-Host '· 当前 app.asar 是客户端原件，保留' -ForegroundColor DarkGray
    foreach ($bk in @($AsarSaved, $AsarOld)) {
        if (Test-Path $bk) {
            Remove-Item $bk -Force
            Write-Host ("· 已删除过期备份 {0}" -f (Split-Path $bk -Leaf)) -ForegroundColor DarkGray
        }
    }
    if (Test-Path $UnpackDir) {
        if (Test-ZhAppDir $UnpackDir) {
            Remove-Item $UnpackDir -Recurse -Force
            Write-Host '· 已删除解包目录 resources\app' -ForegroundColor DarkGray
        } else {
            Write-Host '· resources\app 不是本工具生成的，未删除（客户端不会加载它）' -ForegroundColor Yellow
        }
    }
} else {
    $backup = $null
    if (Test-Path $AsarSaved) { $backup = $AsarSaved }
    elseif (Test-Path $AsarOld) { $backup = $AsarOld }
    if (-not $backup) {
        Done $false '[失败] 没找到可恢复的 app.asar，客户端可能不完整，请重新安装 Antigravity。'
    }

    $bkVer  = Get-AsarVersion $backup
    $exeVer = Get-ClientVersion $AppDir
    if ($bkVer -and $exeVer -and -not $exeVer.StartsWith($bkVer)) {
        Write-Host ("· 注意：备份的 app.asar 版本（{0}）和客户端（{1}）不一致，还原后如有异常请重新安装 Antigravity。" -f $bkVer, $exeVer) -ForegroundColor Yellow
    }

    # 先把 app.asar 放回去，再删 app 目录：中途失败客户端也还能启动
    Move-Item $backup $AsarPath
    Write-Host '· 已恢复原始 app.asar' -ForegroundColor DarkGray
    if (Test-Path $UnpackDir) {
        Remove-Item $UnpackDir -Recurse -Force
        Write-Host '· 已删除解包目录 resources\app' -ForegroundColor DarkGray
    }
}

foreach ($d in @($StagingDir, $OldAppDir)) {
    if (Test-Path $d) { Remove-Item $d -Recurse -Force -ErrorAction SilentlyContinue }
}

if (Test-Path $WorkDir) {
    Remove-Item $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
    Write-Host '· 已清理汉化工作目录' -ForegroundColor DarkGray
}

Done $true '已还原为官方英文界面，重新打开 Antigravity 即可。'
