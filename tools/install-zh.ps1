param(
    [string]$AppDir = '',
    [string]$WorkDir = '',
    [switch]$NoPause
)

$ErrorActionPreference = 'Stop'
$Host.UI.RawUI.WindowTitle = 'Antigravity 简体中文界面 - 安装'

. (Join-Path $PSScriptRoot 'common.ps1')

if (-not $WorkDir) { $WorkDir = Join-Path $env:LOCALAPPDATA 'antigravity-zh' }
$WebUiDir     = Join-Path $WorkDir 'webui'
$WebUiStaging = Join-Path $WorkDir 'webui.new'
$WebUiOld     = Join-Path $WorkDir 'webui.old'

Write-Host ''
Write-Host '=========================================' -ForegroundColor Cyan
Write-Host '  Antigravity 简体中文界面（安装）' -ForegroundColor Cyan
Write-Host '  使用客户端自带的官方中文语言包' -ForegroundColor Cyan
Write-Host '=========================================' -ForegroundColor Cyan
Write-Host ''

# ---------- 1. 找安装目录 ----------
Write-Host '· 查找 Antigravity 安装位置 …'
if (-not $AppDir) {
    $dirs = @(Get-InstallDirs)
    if ($dirs.Count -eq 0) {
        Done $false '[失败] 没找到 Antigravity。请确认已安装桌面客户端（不是浏览器版）。'
    }
    $AppDir = Select-InstallDir $dirs
}

$AppDir = $AppDir.Trim().Trim('"').Trim().TrimEnd('\')
$ResDir     = Join-Path $AppDir 'resources'
$AsarPath   = Join-Path $ResDir 'app.asar'
$AsarSaved  = Join-Path $ResDir 'app.asar.orig-zh'
$UnpackDir  = Join-Path $ResDir 'app'
$StagingDir = Join-Path $ResDir 'app.zh-staging'
$OldAppDir  = Join-Path $ResDir 'app.zh-old'
$Unpacked   = Join-Path $ResDir 'app.asar.unpacked'
$LsBin      = Join-Path $ResDir 'bin\language_server.exe'

if (-not (Test-Path $LsBin)) { Done $false ("[失败] 安装目录不完整：{0}" -f $AppDir) }
Write-Host ("  安装目录：{0}" -f $AppDir) -ForegroundColor DarkGray
$exeVer = Get-ClientVersion $AppDir
if ($exeVer) { Write-Host ("  客户端版本：{0}" -f $exeVer) -ForegroundColor DarkGray }

# ---------- 2. 让用户先退出客户端 ----------
if (-not (Wait-AppExit $AppDir)) {
    Done $false '[失败] 客户端还没退出，文件被占用。退出后重新双击本脚本。'
}

# ---------- 3. 先做只读检查：这版本支持吗 ----------
Write-Host '· 检查客户端是否支持中文语言包 …'
$helpText = ''
$oldEap = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
try {
    $helpText = (& $LsBin --help 2>&1 | Out-String)
} catch {
    $helpText = ''
} finally {
    $ErrorActionPreference = $oldEap
}

if ($helpText -notmatch '(?m)^\s*-{1,2}locale=' -or $helpText -notmatch '(?m)^\s*-{1,2}web_bundle_path=') {
    Done $false @'
[失败] 这个 Antigravity 版本不支持所需参数，为避免把客户端改坏，已停止（没有改动任何文件）。

常见原因：版本太新或太旧。请把客户端版本号反馈给发布者。
'@
}
Write-Host '  参数支持：OK' -ForegroundColor DarkGray

# 客户端同时存在 app.asar 和 app 目录时加载的是 app.asar，所以：
#   有 app.asar        -> 它就是当前版本的原件（首次安装，或客户端更新过）
#   只有 app.asar.orig-zh -> 之前装过汉化，用这份备份重新生成
$fromBackup = $false
if (Test-Path $AsarPath) {
    $SourceAsar = $AsarPath
} elseif (Test-Path $AsarSaved) {
    $SourceAsar = $AsarSaved
    $fromBackup = $true
} else {
    Done $false '[失败] 安装目录里既没有 app.asar 也没有它的备份，无法继续。请重新安装 Antigravity。'
}
$asarVer = Get-AsarVersion $SourceAsar
if (-not $asarVer -or ($exeVer -and $exeVer -ne $asarVer -and $exeVer -ne "$asarVer.0")) {
    Done $false ("[失败] 无法确认 {0}（{1}）与客户端（{2}）版本一致。请等更新完成，必要时重新安装 Antigravity。" -f (Split-Path $SourceAsar -Leaf), $asarVer, $exeVer)
}

# ---------- 4. 从客户端里抽出官方 Web UI（先放到临时目录） ----------
function Find-Marker {
    param([string]$Path, [string]$Marker, [int64]$StartAt = 0, [int64]$ChunkSize = 16MB)
    $fs = [IO.File]::OpenRead($Path)
    try {
        $len = $fs.Length
        $buf = New-Object byte[] $ChunkSize
        $pos = $StartAt
        $overlap = [Math]::Max(0, $Marker.Length - 1)
        $carry = ''
        $enc = [Text.Encoding]::GetEncoding(28591)   # Latin-1：字节与字符一一对应
        while ($pos -lt $len) {
            $fs.Position = $pos
            $read = $fs.Read($buf, 0, $buf.Length)
            if ($read -le 0) { break }
            $s = $carry + $enc.GetString($buf, 0, $read)
            $i = $s.IndexOf($Marker, [StringComparison]::Ordinal)
            if ($i -ge 0) { return [int64]($pos - $carry.Length + $i) }
            $carry = $s.Substring([Math]::Max(0, $s.Length - $overlap))
            $pos += $read
        }
        return [int64]-1
    } finally { $fs.Dispose() }
}

function Read-At {
    param([string]$Path, [int64]$Offset, [int]$Count)
    $fs = [IO.File]::OpenRead($Path)
    try {
        $fs.Position = $Offset
        $buf = New-Object byte[] $Count
        $n = $fs.Read($buf, 0, $Count)
        if ($n -lt $Count) { return $null }
        return $buf
    } finally { $fs.Dispose() }
}

function Copy-Range {
    param([string]$Path, [int64]$Offset, [int64]$Count, [string]$Dest)
    $fs = [IO.File]::OpenRead($Path)
    try {
        $fs.Position = $Offset
        $out = [IO.File]::Open($Dest, [IO.FileMode]::Create, [IO.FileAccess]::Write)
        try {
            $buf = New-Object byte[] 1MB
            $left = $Count
            while ($left -gt 0) {
                $want = [int][Math]::Min([int64]$buf.Length, $left)
                $n = $fs.Read($buf, 0, $want)
                if ($n -le 0) { break }
                $out.Write($buf, 0, $n)
                $left -= $n
            }
        } finally { $out.Dispose() }
    } finally { $fs.Dispose() }
}

function Remove-Staging {
    foreach ($d in @($StagingDir, $WebUiStaging)) {
        if (Test-Path $d) { Remove-Item $d -Recurse -Force -ErrorAction SilentlyContinue }
    }
}

Write-Host '· 从客户端中抽取官方界面资源 …'
if (-not (Test-Path $WorkDir)) { New-Item -ItemType Directory -Path $WorkDir -Force | Out-Null }
$zipPath = Join-Path $WorkDir 'webui.zip'

$i18nPos = Find-Marker -Path $LsBin -Marker 'i18n/zh-CN.json'
if ($i18nPos -lt 0) {
    Done $false '[失败] 这个版本没有自带简体中文语言包，无法汉化（没有改动任何文件）。'
}

$eocdMarker = 'PK' + [char]5 + [char]6
$searchFrom = [Math]::Max([int64]0, $i18nPos - 20MB)
$zipStart = -1; $zipEnd = -1
while ($true) {
    $p = Find-Marker -Path $LsBin -Marker $eocdMarker -StartAt $searchFrom
    if ($p -lt 0) { break }
    $tail = Read-At -Path $LsBin -Offset $p -Count 22
    if ($tail) {
        $cdSize  = [BitConverter]::ToUInt32($tail, 12)
        $cdOff   = [BitConverter]::ToUInt32($tail, 16)
        $entries = [BitConverter]::ToUInt16($tail, 10)
        if ($entries -gt 0 -and $cdSize -gt 0 -and $cdSize -lt 200MB) {
            $start = $p - $cdSize - $cdOff
            if ($start -ge 0 -and $start -lt $i18nPos) {
                $sig = Read-At -Path $LsBin -Offset $start -Count 4
                if ($sig -and $sig[0] -eq 0x50 -and $sig[1] -eq 0x4B) {
                    $zipStart = $start; $zipEnd = $p + 22
                    break
                }
            }
        }
    }
    $searchFrom = $p + 4
}
if ($zipStart -lt 0) { Done $false '[失败] 没能定位界面资源包（没有改动任何文件）。' }

Copy-Range -Path $LsBin -Offset $zipStart -Count ($zipEnd - $zipStart) -Dest $zipPath
if (Test-Path $WebUiStaging) { Remove-Item $WebUiStaging -Recurse -Force }
Expand-Archive -Path $zipPath -DestinationPath $WebUiStaging -Force
Remove-Item $zipPath -Force -ErrorAction SilentlyContinue

foreach ($need in @('index.html', 'main.js', 'i18n\zh-CN.json')) {
    if (-not (Test-Path (Join-Path $WebUiStaging $need))) {
        Remove-Staging
        Done $false ("[失败] 抽取结果不完整（缺少 {0}），没有改动客户端。" -f $need)
    }
}
Write-Host '  界面资源：OK' -ForegroundColor DarkGray

# ---------- 5. 打开 i18n 开关 ----------
# 2.42.0 在初始化之前还会转发 appConfigLocale:a.appConfigLocale。
# 只定位从 window.__APP_CONFIG__ 读语言的初始化对象，保留 storageService 和语言偏好。
function Set-I18nEnabled {
    param([string]$Path)
    $t = [IO.File]::ReadAllText($Path)

    $anchors = [regex]::Matches($t, '\bappConfigLocale\s*:\s*window\.__APP_CONFIG__\?\.locale\b')
    if ($anchors.Count -eq 0) { return 'notfound' }
    if ($anchors.Count -gt 1) { return 'ambiguous' }
    $idx = $anchors[0].Index

    # 只在初始化调用附近查找；结构变化时避免遍历整个压缩文件。
    $lower = [Math]::Max(0, $idx - 1024)
    $upper = [Math]::Min($t.Length, $idx + 1024)
    $depth = 0; $open = -1
    for ($i = $idx - 1; $i -ge $lower; $i--) {
        $ch = $t[$i]
        if ($ch -eq '}') { $depth++ }
        elseif ($ch -eq '{') {
            if ($depth -eq 0) { $open = $i; break } else { $depth-- }
        }
    }
    if ($open -lt 0) { return 'notfound' }

    # 找到匹配的 '}'
    $p = 0; $b = 0; $cD = 0; $inStr = $false; $q = [char]0; $close = -1
    for ($i = $open + 1; $i -lt $upper; $i++) {
        $ch = $t[$i]
        if ($inStr) {
            if ($ch -eq '\') { $i++ }
            elseif ($ch -eq $q) { $inStr = $false }
            continue
        }
        if ($ch -eq '"' -or $ch -eq "'") { $inStr = $true; $q = $ch; continue }
        if ($ch -eq '(') { $p++; continue }
        if ($ch -eq ')') { $p--; continue }
        if ($ch -eq '[') { $b++; continue }
        if ($ch -eq ']') { $b--; continue }
        if ($ch -eq '{') { $cD++; continue }
        if ($ch -eq '}') {
            if ($p -eq 0 -and $b -eq 0 -and $cD -eq 0) { $close = $i; break }
            $cD--; continue
        }
    }
    if ($close -le $idx) { return 'notfound' }

    $obj = $t.Substring($open + 1, $close - $open - 1)

    # 找顶层的 enabled 属性
    $start = 0; $p = 0; $b = 0; $cD = 0; $inStr = $false; $q = [char]0
    $valStart = -1; $valEnd = -1
    for ($i = 0; $i -le $obj.Length; $i++) {
        $atEnd = ($i -eq $obj.Length)
        if (-not $atEnd) {
            $ch = $obj[$i]
            if ($inStr) {
                if ($ch -eq '\') { $i++ }
                elseif ($ch -eq $q) { $inStr = $false }
                continue
            }
            if ($ch -eq '"' -or $ch -eq "'") { $inStr = $true; $q = $ch; continue }
            if ($ch -eq '(') { $p++; continue }
            if ($ch -eq ')') { $p--; continue }
            if ($ch -eq '[') { $b++; continue }
            if ($ch -eq ']') { $b--; continue }
            if ($ch -eq '{') { $cD++; continue }
            if ($ch -eq '}') { $cD--; continue }
        }
        if ($atEnd -or ($ch -eq ',' -and $p -eq 0 -and $b -eq 0 -and $cD -eq 0)) {
            $seg = $obj.Substring($start, $i - $start)
            $ci = $seg.IndexOf(':')
            if ($ci -ge 0 -and $seg.Substring(0, $ci).Trim() -eq 'enabled') {
                if ($valStart -ge 0) { return 'ambiguous' }
                $valStart = $start + $ci + 1; $valEnd = $i
            }
            $start = $i + 1
        }
    }
    if ($valStart -lt 0) { return 'notfound' }
    $value = $obj.Substring($valStart, $valEnd - $valStart).Trim()
    if ($value -in @('!0', 'true')) { return 'already' }
    if ($value -notmatch '^[\w$]+\s*\([\s\S]*\)$') { return 'notfound' }

    $absStart = $open + 1 + $valStart
    $absEnd   = $open + 1 + $valEnd
    $new = $t.Substring(0, $absStart) + '!0' + $t.Substring($absEnd)
    [IO.File]::WriteAllText($Path, $new, (New-Object System.Text.UTF8Encoding($false)))
    return 'patched'
}

Write-Host '· 打开官方语言包开关 …'
$r = Set-I18nEnabled -Path (Join-Path $WebUiStaging 'main.js')
if ($r -eq 'ambiguous') {
    Remove-Staging
    Done $false '[失败] 找到多个可能的语言开关，无法确定修改位置。已停止，没有改动客户端。'
}
if ($r -eq 'notfound') {
    Remove-Staging
    Done $false @'
[失败] 这个版本的界面脚本结构变了，找不到语言开关，已停止（没有改动客户端）。

这通常意味着客户端版本较新，需要更新汉化脚本。
'@
}
Write-Host ("  main.js：{0}" -f $(if ($r -eq 'already') { '已开启' } else { '已修改' })) -ForegroundColor DarkGray

# ---------- 6. 在临时目录里生成打好补丁的 app ----------
function Expand-Asar {
    param([string]$AsarPath, [string]$OutDir)
    $bytes = [IO.File]::ReadAllBytes($AsarPath)
    $h = Read-AsarHeader $bytes
    $base = $h.Base

    $stack = New-Object System.Collections.Stack
    $stack.Push([pscustomobject]@{ Node = $h.Header; Dir = $OutDir })
    $count = 0
    while ($stack.Count -gt 0) {
        $cur = $stack.Pop()
        if (-not (Test-Path $cur.Dir)) { New-Item -ItemType Directory -Path $cur.Dir -Force | Out-Null }
        foreach ($prop in $cur.Node.files.PSObject.Properties) {
            $entry = $prop.Value
            $target = Join-Path $cur.Dir $prop.Name
            if ($entry.PSObject.Properties.Name -contains 'files') {
                $stack.Push([pscustomobject]@{ Node = $entry; Dir = $target })
                continue
            }
            if ($entry.PSObject.Properties.Name -contains 'unpacked') { continue }
            $size = [int64]$entry.size
            $off  = [int64]$entry.offset
            if ($size -eq 0) {
                [IO.File]::WriteAllBytes($target, (New-Object byte[] 0))
            } else {
                $buf = New-Object byte[] $size
                [Array]::Copy($bytes, $base + $off, $buf, 0, $size)
                [IO.File]::WriteAllBytes($target, $buf)
            }
            $count++
        }
    }
    return $count
}

# 只给本机直接启动的 language_server 加参数。
# WSL 和远程 SSH 主机上的 language_server 不加：这个路径在那边不存在。
function Add-LsArgsPatch {
    param([string]$DistDir, [string]$WebUiPath)
    $f = Join-Path $DistDir 'languageServer.js'
    if (-not (Test-Path $f)) { return 'notfound' }
    $t = [IO.File]::ReadAllText($f)
    if ($t.Contains($PatchMarker)) { return 'already' }

    $anchors = [regex]::Matches($t, '(?m)^([ \t]*)let spawnCmd = exports\.LS_BINARY;')
    if ($anchors.Count -ne 1) { return 'notfound' }
    if ($t -notmatch 'const\s*\{[^}]*\bwsl\b[^}]*\}\s*=\s*options') { return 'notfound' }
    if ($t -notmatch '(?m)^\s*const args = \[') { return 'notfound' }

    $indent = $anchors[0].Groups[1].Value
    $jsPath = ($WebUiPath | ConvertTo-Json)   # 带引号并转义好的 JS 字符串
    $lines = @(
        "/* $($PatchMarker): 由「Antigravity 简体中文界面」安装脚本插入，卸载时随 app 目录一起删除 */",
        'if (!wsl) {',
        '    try {',
        "        const zhWebUi = $jsPath;",
        "        if (require('fs').existsSync(require('path').join(zhWebUi, 'index.html'))) {",
        "            args.push('--locale', 'zh-CN', '--web_bundle_path', zhWebUi);",
        '        }',
        '    }',
        '    catch (e) { /* 失败就保持原样 */ }',
        '}'
    )
    $block = (($lines | ForEach-Object { $indent + $_ }) -join "`n") + "`n"
    $new = $t.Substring(0, $anchors[0].Index) + $block + $t.Substring($anchors[0].Index)
    [IO.File]::WriteAllText($f, $new, (New-Object System.Text.UTF8Encoding($false)))
    return 'patched'
}

Write-Host '· 生成中文版客户端文件 …'
try {
    if (Test-Path $StagingDir) { Remove-Item $StagingDir -Recurse -Force }
    $n = Expand-Asar -AsarPath $SourceAsar -OutDir $StagingDir
    Write-Host ("  解包 {0} 个文件" -f $n) -ForegroundColor DarkGray
    if (Test-Path $Unpacked) {
        Get-ChildItem $Unpacked -Force | ForEach-Object { Copy-Item $_.FullName $StagingDir -Recurse -Force }
    }
} catch {
    Remove-Staging
    Done $false ("[失败] 解包 app.asar 出错：{0}`n没有改动客户端。" -f $_.Exception.Message)
}

$r2 = Add-LsArgsPatch -DistDir (Join-Path $StagingDir 'dist') -WebUiPath $WebUiDir
if ($r2 -ne 'patched') {
    Remove-Staging
    Done $false @'
[失败] 这个版本启动 language_server 的代码结构变了，找不到插入点，已停止（没有改动客户端）。

这通常意味着客户端版本较新，需要更新汉化脚本。
'@
}
Write-Host '  language_server 参数：已插入（仅本机，不含 WSL / 远程 SSH）' -ForegroundColor DarkGray

foreach ($need in @('package.json', 'dist\main.js', 'dist\languageServer.js', 'dist\lsDefaults.js')) {
    if (-not (Test-Path (Join-Path $StagingDir $need))) {
        Remove-Staging
        Done $false ("[失败] 解包结果不完整（缺少 {0}），没有改动客户端。" -f $need)
    }
}

# ---------- 7. 切换：到这一步才真正改动客户端 ----------
# 顺序保证任何一步失败时客户端都还能启动：
#   先放好 app 目录，最后才把 app.asar 挪成备份（挪走之前客户端仍加载 app.asar）。
Write-Host '· 应用改动 …'

if (Test-Path $WebUiOld) { Remove-Item $WebUiOld -Recurse -Force }
if (Test-Path $WebUiDir) { Rename-Item $WebUiDir (Split-Path $WebUiOld -Leaf) }
try {
    Rename-Item $WebUiStaging (Split-Path $WebUiDir -Leaf)
} catch {
    if (Test-Path $WebUiOld) { Rename-Item $WebUiOld (Split-Path $WebUiDir -Leaf) }
    Remove-Staging
    Done $false ("[失败] 无法写入界面资源目录：{0}`n客户端没有被改动。" -f $_.Exception.Message)
}
if (Test-Path $WebUiOld) { Remove-Item $WebUiOld -Recurse -Force -ErrorAction SilentlyContinue }

$movedOldApp = $false
try {
    if (Test-Path $OldAppDir) { Remove-Item $OldAppDir -Recurse -Force }
    if (Test-Path $UnpackDir) {
        Rename-Item $UnpackDir (Split-Path $OldAppDir -Leaf)
        $movedOldApp = $true
    }
    Rename-Item $StagingDir (Split-Path $UnpackDir -Leaf)
} catch {
    if ($movedOldApp -and -not (Test-Path $UnpackDir)) {
        Rename-Item $OldAppDir (Split-Path $UnpackDir -Leaf) -ErrorAction SilentlyContinue
    }
    Remove-Staging
    Done $false ("[失败] 无法替换 resources\app 目录：{0}`n已恢复到运行脚本之前的状态。请确认客户端已完全退出后重试。" -f $_.Exception.Message)
}

if (-not $fromBackup) {
    try {
        # 每次都用当前的 app.asar 覆盖旧备份，保证备份和客户端版本一致
        if (Test-Path $AsarSaved) { Remove-Item $AsarSaved -Force }
        Move-Item $AsarPath $AsarSaved
    } catch {
        Done $false ("[失败] 无法把 app.asar 改名为备份：{0}`n客户端仍可正常使用（英文界面）。请确认客户端已完全退出后重试。" -f $_.Exception.Message)
    }
}

if (Test-Path $OldAppDir) { Remove-Item $OldAppDir -Recurse -Force -ErrorAction SilentlyContinue }

Write-Host ''
Write-Host '安装完成。重新打开 Antigravity，默认使用简体中文。' -ForegroundColor Green
Write-Host '如仍显示英文，且 Settings → Appearance 中有 Language 选项，请选择简体中文。' -ForegroundColor DarkGray
Write-Host '客户端更新后若汉化失效，重新双击「一键安装中文」即可。' -ForegroundColor DarkGray
Write-Host ("工作目录：{0}" -f $WorkDir) -ForegroundColor DarkGray
if (-not $NoPause) { Read-Host '按回车退出' | Out-Null }
exit 0
