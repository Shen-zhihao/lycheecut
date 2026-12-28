#requires -Version 5.1
<#
Prepare before replacing an existing installation:
  -PrepareOnly -Destination <installed node.exe> -Prepared <installer temp node.exe> [-Source <file or directory>]
This always preserves a verified copy at Prepared, even when reusing the old installation.
After extracting application resources:
  -Destination <installed node.exe> -Prepared <installer temp node.exe>
The second invocation only verifies and copies; it never downloads.
Without Prepared, a direct invocation may reuse or download and install Node in one step.
No Node executable is run by this script. Output contains status text, not a path protocol.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][ValidateNotNullOrEmpty()][string]$Destination,
    [string]$Source,
    [string]$Prepared,
    [string]$Existing,
    [switch]$PrepareOnly
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8
$ProgressPreference = 'SilentlyContinue'

function Write-Status([string]$Message) {
    [Console]::Out.WriteLine($Message)
}

function Get-NodePath([string]$Candidate) {
    $full = [System.IO.Path]::GetFullPath($Candidate)
    if ([System.IO.Directory]::Exists($full)) { $full = Join-Path $full 'node.exe' }
    return $full
}

function Test-NodeFile([string]$Candidate) {
    if ([string]::IsNullOrWhiteSpace($Candidate)) { return $false }
    try {
        $file = Get-Item -LiteralPath $Candidate -Force -ErrorAction Stop
        if ($file.PSIsContainer -or $file.Length -ne [long]$script:Metadata.bytes) { return $false }
        $hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256 -ErrorAction Stop).Hash
        return $hash.Equals([string]$script:Metadata.sha256, [System.StringComparison]::OrdinalIgnoreCase)
    } catch { return $false }
}

function Get-TargetPath([string]$Candidate) {
    $full = [System.IO.Path]::GetFullPath($Candidate)
    if ([System.IO.Path]::GetFileName($full) -ine 'node.exe') { throw 'Node 目标文件名必须为 node.exe。' }
    if ([System.IO.Directory]::Exists($full)) { throw 'Node 目标路径是目录，请选择 node.exe 文件路径。' }
    if ([System.IO.File]::Exists($full)) {
        $attributes = [System.IO.File]::GetAttributes($full)
        if (($attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Node 目标文件不能是链接。' }
    }
    return $full
}

function Copy-VerifiedNode([string]$From, [string]$To) {
    if (-not (Test-NodeFile $From)) { throw 'Node 源文件已变化或校验失败，请重新准备。' }
    if (Test-NodeFile $To) { return }
    $parent = [System.IO.Path]::GetDirectoryName($To)
    [void][System.IO.Directory]::CreateDirectory($parent)
    $temporary = Join-Path $parent ('.node-' + [guid]::NewGuid().ToString('N') + '.copying')
    try {
        [System.IO.File]::Copy($From, $temporary, $false)
        if (-not (Test-NodeFile $temporary)) { throw 'Node 复制后的文件校验失败，旧文件已保留。' }
        if ([System.IO.File]::Exists($To)) {
            # Replace is atomic on the installation filesystem. A failure keeps the old file.
            [System.IO.File]::Replace($temporary, $To, $null, $true)
        } else {
            [System.IO.File]::Move($temporary, $To)
        }
    } finally {
        if ([System.IO.File]::Exists($temporary)) { Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue }
    }
}

function Download-NodeFile([string]$Url, [string]$Target) {
    $uri = New-Object System.Uri($Url)
    $response = $null
    $inputStream = $null
    $outputStream = $null
    try {
        for ($redirect = 0; $redirect -le 5; $redirect++) {
            if ($uri.Scheme -ne 'https' -or $uri.UserInfo) { throw 'Node 下载地址必须使用不含凭据的 HTTPS。' }
            $request = [System.Net.HttpWebRequest]::Create($uri)
            $request.Method = 'GET'
            $request.AllowAutoRedirect = $false
            $request.Timeout = 30000
            $request.ReadWriteTimeout = 30000
            $request.UserAgent = 'LycheeCut-Installer'
            $response = $request.GetResponse()
            $status = [int]$response.StatusCode
            if ($status -ge 300 -and $status -le 399) {
                $location = $response.Headers['Location']
                if (-not $location -or $redirect -eq 5) { throw 'Node 下载地址重定向异常。' }
                $next = New-Object System.Uri($uri, $location)
                $response.Close()
                $response = $null
                $uri = $next
                continue
            }
            if ($status -ne 200) { throw ('Node 下载服务返回状态 ' + $status + '。') }
            break
        }
        if ($null -eq $response) { throw '未能连接 Node 下载服务。' }
        if ($response.ContentLength -ge 0 -and $response.ContentLength -ne [long]$script:Metadata.bytes) {
            throw 'Node 下载文件长度与固定版本不一致。'
        }
        $inputStream = $response.GetResponseStream()
        $outputStream = [System.IO.File]::Open($Target, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
        $buffer = New-Object byte[] 131072
        $received = [long]0
        $lastProgress = 0
        $clock = [System.Diagnostics.Stopwatch]::StartNew()
        while (($count = $inputStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
            $received += $count
            if ($received -gt [long]$script:Metadata.bytes) { throw 'Node 下载内容超过固定版本大小，已停止。' }
            if ($clock.Elapsed.TotalMinutes -gt 12) { throw 'Node 下载超时，请检查网络或选择已有 Node 文件。' }
            $outputStream.Write($buffer, 0, $count)
            $percent = [int][Math]::Floor(100.0 * $received / [long]$script:Metadata.bytes)
            if ($percent -ge $lastProgress + 10) {
                Write-Status ('正在下载 Node 运行环境：' + $percent + '%')
                $lastProgress = $percent
            }
        }
        if ($received -ne [long]$script:Metadata.bytes) { throw 'Node 下载不完整，请重新准备。' }
        $outputStream.Flush()
    } finally {
        if ($null -ne $outputStream) { $outputStream.Dispose() }
        if ($null -ne $inputStream) { $inputStream.Dispose() }
        if ($null -ne $response) { $response.Close() }
    }
}

$downloaded = $null
try {
    $metadataFile = Join-Path $PSScriptRoot 'node-runtime.json'
    $script:Metadata = Get-Content -LiteralPath $metadataFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($script:Metadata.schema_version -ne 1 -or $script:Metadata.version -ne '24.22.2' -or
        $script:Metadata.platform -ne 'win32' -or $script:Metadata.arch -ne 'x64' -or
        $script:Metadata.bytes -ne 93922624 -or
        $script:Metadata.sha256 -cne '1c331340fa6cac5e4294725959070a143fa0507195a78ad77eed7943f719aac9') {
        throw 'Node 运行环境元数据与安装程序不匹配，请重新下载安装包。'
    }
    if (-not [Environment]::Is64BitOperatingSystem) { throw '此安装包需要 Windows x64 系统。' }
    $destinationPath = Get-TargetPath $Destination
    $preparedPath = if ($Prepared) { Get-TargetPath $Prepared } else { $null }
    if ($PrepareOnly -and -not $preparedPath) { throw '准备阶段必须指定临时 Node 文件路径。' }
    if ($PrepareOnly -and $preparedPath.Equals($destinationPath, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw '准备阶段的临时 Node 路径不能与安装目标相同。'
    }

    # The installation phase must never start a download after old files were replaced.
    if (-not $PrepareOnly -and $preparedPath) {
        if ($Source) { throw '安装阶段不能同时指定 Source 和 Prepared。' }
        if (-not (Test-NodeFile $preparedPath)) { throw '已准备的 Node 文件缺失或校验失败，请返回重新准备。' }
        Copy-VerifiedNode $preparedPath $destinationPath
        Write-Status 'Node 运行环境已安装，完整性校验通过。'
        exit 0
    }

    $candidate = $null
    if ($Source) {
        $selected = Get-NodePath $Source
        if (-not (Test-NodeFile $selected)) {
            throw '所选位置不是本产品要求的官方 Node 24.22.2 Windows x64 文件。请选择正确目录，或清空自定义路径后自动下载。'
        }
        $candidate = $selected
        Write-Status '已校验所选 Node 文件。'
    } elseif ($preparedPath -and (Test-NodeFile $preparedPath)) {
        $candidate = $preparedPath
        Write-Status '已校验安装程序准备的 Node 文件。'
    } elseif (Test-NodeFile $destinationPath) {
        $candidate = $destinationPath
        Write-Status '已校验并复用现有安装中的 Node 文件。'
    } else {
        if ($Existing) {
            try { $oldNode = Get-NodePath $Existing } catch { $oldNode = $null }
            if ($oldNode -and (Test-NodeFile $oldNode)) {
                $candidate = $oldNode
                Write-Status '已校验旧版本的 Node，将保存到安装程序临时目录。'
            }
        }
        foreach ($directory in ($env:PATH -split ';')) {
            if ($candidate) { break }
            if ([string]::IsNullOrWhiteSpace($directory)) { continue }
            try { $found = Get-NodePath $directory.Trim().Trim('"') } catch { continue }
            if (Test-NodeFile $found) {
                $candidate = $found
                Write-Status '已找到匹配版本的本机 Node，将复制为应用独立运行环境。'
                break
            }
        }
    }

    $targetPath = if ($PrepareOnly) { $preparedPath } else { $destinationPath }
    if (-not $candidate) {
        $parent = [System.IO.Path]::GetDirectoryName($targetPath)
        [void][System.IO.Directory]::CreateDirectory($parent)
        [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor [System.Net.SecurityProtocolType]::Tls12
        $attempt = 0
        foreach ($url in @($script:Metadata.urls)) {
            $attempt++
            $downloaded = Join-Path $parent ('.node-' + [guid]::NewGuid().ToString('N') + '.download')
            Write-Status ('正在准备 Node 24.22.2，下载源 ' + $attempt + '/' + @($script:Metadata.urls).Count + '。')
            try {
                Download-NodeFile ([string]$url) $downloaded
                if (-not (Test-NodeFile $downloaded)) { throw 'Node 下载文件 SHA-256 校验失败。' }
                $candidate = $downloaded
                break
            } catch {
                [Console]::Error.WriteLine(('此下载源未完成：' + $_.Exception.Message))
                if ([System.IO.File]::Exists($downloaded)) { Remove-Item -LiteralPath $downloaded -Force -ErrorAction SilentlyContinue }
                $downloaded = $null
            }
        }
        if (-not $candidate) { throw '无法准备 Node。请检查网络后重试，或选择官方 Node 24.22.2 Windows x64 所在目录；离线安装可使用完整包。' }
    }
    Copy-VerifiedNode $candidate $targetPath
    if ($PrepareOnly) { Write-Status 'Node 已保存到安装程序临时目录，完整性校验通过。' }
    else { Write-Status 'Node 运行环境已安装，完整性校验通过。' }
    exit 0
} catch {
    [Console]::Error.WriteLine(('Node 准备失败：' + $_.Exception.Message))
    exit 1
} finally {
    if ($downloaded -and [System.IO.File]::Exists($downloaded)) {
        Remove-Item -LiteralPath $downloaded -Force -ErrorAction SilentlyContinue
    }
}
