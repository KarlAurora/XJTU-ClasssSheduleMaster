param(
  [int]$Port = 18721,
  [switch]$Dev,
  [switch]$Rebuild,
  [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
try {
  $Host.UI.RawUI.WindowTitle = '仙交排课大师 · XJTU Schedule Master'
} catch {}

if ($Port -lt 1024 -or $Port -gt 65500) {
  $Port = 18721
}

$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $ProjectRoot

function Write-Info([string]$msg) {
  Write-Host "[INFO] $msg" -ForegroundColor Cyan
}

function Write-Ok([string]$msg) {
  Write-Host "[ OK ] $msg" -ForegroundColor Green
}

function Write-Warn([string]$msg) {
  Write-Host "[WARN] $msg" -ForegroundColor Yellow
}

function Write-Err([string]$msg) {
  Write-Host "[ERR ] $msg" -ForegroundColor Red
}

function Invoke-LocalGet([string]$Uri, [int]$TimeoutMs = 1500) {
  $req = [System.Net.HttpWebRequest]::Create($Uri)
  $req.Method = 'GET'
  $req.Timeout = $TimeoutMs
  $req.ReadWriteTimeout = $TimeoutMs
  $req.Proxy = $null
  $resp = $null
  try {
    $resp = $req.GetResponse()
    $stream = $resp.GetResponseStream()
    $reader = [System.IO.StreamReader]::new($stream, [System.Text.Encoding]::UTF8)
    try {
      return $reader.ReadToEnd()
    } finally {
      $reader.Dispose()
    }
  } finally {
    if ($resp) { $resp.Close() }
  }
}

function Test-PlannerHealth([int]$CheckPort) {
  try {
    $body = Invoke-LocalGet "http://127.0.0.1:$CheckPort/api/health" 1500
    $resp = $body | ConvertFrom-Json
    return ($resp.ok -eq $true -and $resp.mode -eq 'read-only-planner')
  } catch {
    return $false
  }
}

function Test-PortFree([int]$CheckPort) {
  if ($CheckPort -lt 1024 -or $CheckPort -gt 65535) { return $false }
  $listener = $null
  try {
    $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $CheckPort)
    $listener.Start()
    return $true
  } catch {
    return $false
  } finally {
    if ($listener) {
      try { $listener.Stop() } catch {}
    }
  }
}

function Find-FreePort([int]$StartPort) {
  $base = if ($StartPort -ge 1024 -and $StartPort -le 65500) { $StartPort } else { 18721 }
  for ($p = $base; $p -le ($base + 30); $p++) {
    if (Test-PortFree $p) {
      return $p
    }
  }
  throw "端口 $base-$($base + 30) 均被占用，请使用 -Port 参数指定其他端口。"
}

function Test-BuildRequired {
  if ($Rebuild) { return $true }

  $webEntry = Join-Path $ProjectRoot 'dist\index.html'
  $srvEntry = Join-Path $ProjectRoot 'dist-server\server\index.js'
  if (-not (Test-Path $webEntry) -or -not (Test-Path $srvEntry)) {
    return $true
  }

  $oldestBuild = @(
    (Get-Item $webEntry).LastWriteTimeUtc,
    (Get-Item $srvEntry).LastWriteTimeUtc
  ) | Sort-Object | Select-Object -First 1

  $watchDirs = @('src', 'shared', 'server')
  foreach ($dir in $watchDirs) {
    $full = Join-Path $ProjectRoot $dir
    if (Test-Path $full) {
      $newer = Get-ChildItem -Path $full -Recurse -File | Where-Object { $_.LastWriteTimeUtc -gt $oldestBuild } | Select-Object -First 1
      if ($newer) { return $true }
    }
  }

  foreach ($f in @('index.html', 'package.json', 'vite.config.ts', 'tsconfig.json', 'tsconfig.server.json')) {
    $fp = Join-Path $ProjectRoot $f
    if ((Test-Path $fp) -and ((Get-Item $fp).LastWriteTimeUtc -gt $oldestBuild)) {
      return $true
    }
  }

  return $false
}

Write-Host ''
Write-Host '======================================================' -ForegroundColor Blue
Write-Host '   仙交排课大师 · XJTU-ClasssSheduleMaster WebUI 启动器' -ForegroundColor White
Write-Host '======================================================' -ForegroundColor Blue
Write-Host ''

# 1. 检查 Node.js
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Err '未检测到 Node.js，请先安装 Node.js (>= 20): https://nodejs.org/'
  exit 1
}
$nodeVer = (& node -v).Trim()
Write-Info "Node.js: $nodeVer"

# 2. 选择包管理器（优先 pnpm，回退 npm）
$pkgMgr = $null
if (Get-Command pnpm -ErrorAction SilentlyContinue) {
  $pkgMgr = 'pnpm'
} elseif (Get-Command npm -ErrorAction SilentlyContinue) {
  $pkgMgr = 'npm'
} else {
  Write-Err '未检测到 pnpm 或 npm，请确认 Node.js 安装完整。'
  exit 1
}

# 3. 检查依赖是否已安装
if (-not (Test-Path (Join-Path $ProjectRoot 'node_modules'))) {
  Write-Info "首次启动，正在使用 $pkgMgr 安装项目依赖..."
  & $pkgMgr install
  if ($LASTEXITCODE -ne 0) {
    Write-Err '依赖安装失败，请检查网络连接后重试。'
    exit 1
  }
  Write-Ok '依赖安装完成。'
}

# 4. 开发热重载模式 (-Dev)
if ($Dev) {
  Write-Info '以开发热重载模式启动 (前端 http://127.0.0.1:18720 + 代理 127.0.0.1:18721)...'
  if (-not $NoBrowser) {
    Start-Job -ScriptBlock {
      $url = 'http://127.0.0.1:18720'
      for ($i = 0; $i -lt 40; $i++) {
        Start-Sleep -Milliseconds 500
        try {
          $req = [System.Net.HttpWebRequest]::Create($url)
          $req.Timeout = 1500
          $req.Proxy = $null
          $r = $req.GetResponse()
          $code = [int]$r.StatusCode
          $r.Close()
          if ($code -eq 200) {
            Start-Process $url
            break
          }
        } catch {}
      }
    } | Out-Null
  }
  & $pkgMgr run dev
  exit $LASTEXITCODE
}

# 5. 检测是否已有实例在目标端口运行
if ((-not $Rebuild) -and (Test-PlannerHealth $Port)) {
  $existingUrl = "http://127.0.0.1:$Port"
  Write-Ok "检测到仙交排课大师已在运行：$existingUrl"
  if (-not $NoBrowser) {
    Write-Info '正在为你打开浏览器...'
    Start-Process $existingUrl
  }
  exit 0
}

# 6. 按需构建生产包
if (Test-BuildRequired) {
  Write-Info '检测到首次运行或源码更新，正在构建 WebUI 与本地只读服务...'
  & $pkgMgr run build
  if ($LASTEXITCODE -ne 0) {
    Write-Err '构建失败，请查看上方报错信息。'
    exit 1
  }
  Write-Ok '构建完成。'
}

# 7. 选择可用端口
$targetPort = Find-FreePort $Port
if ($targetPort -ne $Port) {
  Write-Warn "默认端口 $Port 已被其他程序占用，已自动切换至端口 $targetPort。"
}

$url = "http://127.0.0.1:$targetPort"
Write-Info "正在启动本地服务：$url ..."

$psi = [System.Diagnostics.ProcessStartInfo]::new()
$psi.FileName = $nodeCmd.Source
$psi.Arguments = 'dist-server/server/index.js'
$psi.WorkingDirectory = $ProjectRoot
$psi.UseShellExecute = $false
$psi.EnvironmentVariables['PORT'] = "$targetPort"

$proc = [System.Diagnostics.Process]::new()
$proc.StartInfo = $psi

try {
  [void]$proc.Start()

  $ready = $false
  for ($i = 0; $i -lt 40; $i++) {
    if ($proc.HasExited) {
      throw "本地服务异常退出（ExitCode=$($proc.ExitCode)）。"
    }
    if (Test-PlannerHealth $targetPort) {
      $ready = $true
      break
    }
    Start-Sleep -Milliseconds 250
  }

  if (-not $ready) {
    throw '等待本地服务就绪超时，请检查端口或防火墙设置。'
  }

  Write-Host ''
  Write-Ok "WebUI 已就绪：$url"
  Write-Host '  - 严格只读模式：绝不提交选课或退课操作' -ForegroundColor DarkGray
  Write-Host '  - 关闭本窗口或按 Ctrl+C 即可停止服务' -ForegroundColor DarkGray
  Write-Host ''

  if (-not $NoBrowser) {
    Start-Process $url
  }

  $proc.WaitForExit()
  if ($proc.ExitCode -ne 0) {
    exit $proc.ExitCode
  }
} finally {
  if ($proc -and -not $proc.HasExited) {
    Write-Info '正在停止本地服务...'
    try { $proc.Kill() } catch {}
    try { $proc.WaitForExit(3000) } catch {}
  }
}
