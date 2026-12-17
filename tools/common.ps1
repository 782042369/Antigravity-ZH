# 安装 / 卸载脚本共用的函数

$PatchMarker = 'antigravity-zh-patch'

function Done($ok, $msg) {
    Write-Host ''
    if ($ok) { Write-Host $msg -ForegroundColor Green }
    else     { Write-Host $msg -ForegroundColor Red }
    if (-not $NoPause) { Read-Host '按回车退出' | Out-Null }
    exit ($(if ($ok) { 0 } else { 1 }))
}

# 把一个可能带引号、空格或根本无效的路径整理成安装目录；不是有效安装目录时返回 $null，不抛错
function Resolve-InstallDir {
    param([string]$Path)
    try {
        if (-not $Path) { return $null }
        $p = $Path.Trim().Trim('"').Trim().TrimEnd('\')
        if (-not $p) { return $null }
        if (Test-Path -LiteralPath (Join-Path $p 'resources\bin\language_server.exe')) { return $p }
    } catch { }
    return $null
}

function Get-InstallDirs {
    $found = New-Object System.Collections.Generic.List[string]
    $candidates = New-Object System.Collections.Generic.List[string]
    foreach ($pair in @(
            @($env:LOCALAPPDATA, 'Programs\antigravity'),
            @($env:ProgramFiles, 'Antigravity'),
            @(${env:ProgramFiles(x86)}, 'Antigravity'))) {
        if ($pair[0]) { $candidates.Add($pair[0].TrimEnd('\') + '\' + $pair[1]) }
    }
    if ($env:LOCALAPPDATA) {
        try {
            $programsDir = $env:LOCALAPPDATA.TrimEnd('\') + '\Programs'
            if (Test-Path -LiteralPath $programsDir) {
                Get-ChildItem -LiteralPath $programsDir -Directory -ErrorAction SilentlyContinue | ForEach-Object { $candidates.Add($_.FullName) }
            }
        } catch { }
    }
    $regRoots = @(
        'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
    )
    foreach ($root in $regRoots) {
        # 单条注册表记录异常（带引号的路径、不存在的盘符、读不出的键）只跳过，不中断
        try {
            if (-not (Test-Path $root)) { continue }
            foreach ($key in @(Get-ChildItem $root -ErrorAction SilentlyContinue)) {
                try {
                    $props = Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction SilentlyContinue
                    if ($props -and $props.DisplayName -like '*Antigravity*' -and $props.InstallLocation) {
                        $candidates.Add([string]$props.InstallLocation)
                    }
                } catch { }
            }
        } catch { }
    }
    foreach ($c in $candidates) {
        $dir = Resolve-InstallDir $c
        if ($dir) { $found.Add($dir) }
    }
    $seen = @{}
    foreach ($d in $found) {
        $key = $d.ToLowerInvariant()
        if (-not $seen.ContainsKey($key)) { $seen[$key] = $true; $d }
    }
}

function Select-InstallDir {
    param([string[]]$Dirs)
    if ($Dirs.Count -eq 1) { return $Dirs[0] }
    Write-Host ''
    Write-Host '找到多个安装：' -ForegroundColor Yellow
    for ($i = 0; $i -lt $Dirs.Count; $i++) { Write-Host ("  [{0}] {1}" -f ($i + 1), $Dirs[$i]) }
    $pick = Read-Host ("请输入序号（1-{0}）" -f $Dirs.Count)
    $n = 0
    if (-not [int]::TryParse($pick, [ref]$n) -or $n -lt 1 -or $n -gt $Dirs.Count) {
        Done $false '[失败] 序号无效。'
    }
    return $Dirs[$n - 1]
}

# 该安装目录下仍在运行的客户端进程（含托盘后台进程和 language_server）
function Get-AppProcesses {
    param([string]$AppDir)
    $prefix = $AppDir.TrimEnd('\') + '\'
    @(Get-CimInstance Win32_Process -Filter "Name='Antigravity.exe' OR Name='language_server.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) })
}

function Wait-AppExit {
    param([string]$AppDir, [int]$TimeoutSec = 90)
    if ((Get-AppProcesses $AppDir).Count -eq 0) { return $true }
    Write-Host ''
    Write-Host '· 检测到 Antigravity 还在运行（包括托盘里的后台进程）。' -ForegroundColor Yellow
    Write-Host '  请先完全退出：关闭所有窗口，并在右下角托盘图标上右键 → Quit。'
    $waited = 0
    while ($waited -lt $TimeoutSec) {
        Start-Sleep -Seconds 3
        $waited += 3
        if ((Get-AppProcesses $AppDir).Count -eq 0) { return $true }
        Write-Host ("  等待客户端退出 … {0}s" -f $waited) -ForegroundColor DarkGray
    }
    return $false
}

function Read-AsarHeader {
    param([byte[]]$Bytes)
    $headerSize = [BitConverter]::ToUInt32($Bytes, 4)
    $jsonLen    = [BitConverter]::ToUInt32($Bytes, 12)
    $json = [Text.Encoding]::UTF8.GetString($Bytes, 16, $jsonLen)
    [pscustomobject]@{ Header = ($json | ConvertFrom-Json); Base = [int64](8 + $headerSize) }
}

# 读 asar 里 package.json 的 version；读不到返回 ''
function Get-AsarVersion {
    param([string]$AsarPath)
    try {
        $bytes = [IO.File]::ReadAllBytes($AsarPath)
        $h = Read-AsarHeader $bytes
        $entry = $h.Header.files.'package.json'
        if (-not $entry) { return '' }
        $text = [Text.Encoding]::UTF8.GetString($bytes, $h.Base + [int64]$entry.offset, [int]$entry.size)
        return [string]($text | ConvertFrom-Json).version
    } catch { return '' }
}

function Get-ClientVersion {
    param([string]$AppDir)
    try { return [string](Get-Item (Join-Path $AppDir 'Antigravity.exe')).VersionInfo.FileVersion } catch { return '' }
}

# resources\app 目录是不是本工具（或它的旧版）生成的
function Test-ZhAppDir {
    param([string]$Dir)
    foreach ($rel in @('dist\languageServer.js', 'dist\lsDefaults.js')) {
        $f = Join-Path $Dir $rel
        if ((Test-Path $f) -and [IO.File]::ReadAllText($f).Contains($PatchMarker)) { return $true }
    }
    return $false
}
