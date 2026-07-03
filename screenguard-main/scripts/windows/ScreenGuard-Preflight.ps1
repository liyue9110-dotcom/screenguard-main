param(
  [ValidateSet("Server", "Client", "Both")]
  [string]$Role = "Both",
  [string]$ServerIp = "",
  [switch]$OpenFirewall
)

$ErrorActionPreference = "Continue"

function Write-Check {
  param(
    [string]$Name,
    [bool]$Ok,
    [string]$Detail = ""
  )
  $status = if ($Ok) { "OK" } else { "FAIL" }
  $color = if ($Ok) { "Green" } else { "Red" }
  Write-Host ("[{0}] {1} {2}" -f $status, $Name, $Detail) -ForegroundColor $color
}

function Test-Port {
  param([string]$HostName, [int]$Port)
  try {
    return (Test-NetConnection $HostName -Port $Port -WarningAction SilentlyContinue).TcpTestSucceeded
  } catch {
    return $false
  }
}

function Get-MySqlExe {
  $candidates = @(
    "mysql.exe",
    "C:\Program Files\MySQL\MySQL Server 8.4\bin\mysql.exe",
    "C:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe",
    "C:\Program Files\MariaDB 11.8\bin\mysql.exe",
    "C:\Program Files\MariaDB 11.4\bin\mysql.exe",
    "C:\Program Files\MariaDB 10.11\bin\mysql.exe"
  )
  foreach ($candidate in $candidates) {
    $cmd = Get-Command $candidate -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    if (Test-Path $candidate) { return $candidate }
  }
  return ""
}

function Test-IsAdministrator {
  try {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  } catch {
    return $false
  }
}

function Open-FirewallPort {
  param([string]$Name, [string]$Protocol, [int]$Port)
  $ruleName = "ScreenGuard $Name $Protocol $Port"
  try {
    $existing = Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
    if ($existing) { return $true }
    New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol $Protocol -LocalPort $Port -ErrorAction Stop | Out-Null
    return $true
  } catch {
    Write-Host ("[FAIL] Firewall rule {0} {1}/{2}: {3}" -f $ruleName, $Protocol, $Port, $_.Exception.Message) -ForegroundColor Red
    return $false
  }
}

function Test-ScreenGuardDatabase {
  param([string]$MySqlExe)
  if (-not $MySqlExe) { return $false }
  try {
    & $MySqlExe "--host=127.0.0.1" "--port=3306" "--user=screenguard" "--password=sg_dev_2026" "--database=screenguard" "--execute=SELECT 1;" *> $null
    return $LASTEXITCODE -eq 0
  } catch {
    return $false
  }
}

Write-Host "ScreenGuard Windows Preflight" -ForegroundColor Cyan
Write-Host ("Role: {0}" -f $Role)

$is64 = [Environment]::Is64BitOperatingSystem
Write-Check "Windows x64" $is64 ([Environment]::OSVersion.VersionString)

if ($Role -eq "Server" -or $Role -eq "Both") {
  Write-Host ""
  Write-Host "Server checks" -ForegroundColor Cyan

  $services = Get-Service | Where-Object {
    $_.Name -match "mysql|mariadb" -or $_.DisplayName -match "mysql|mariadb"
  }
  $runningDb = $services | Where-Object { $_.Status -eq "Running" }
  Write-Check "MySQL/MariaDB service running" ($runningDb.Count -gt 0) (($services | Select-Object -First 3 -ExpandProperty DisplayName) -join ", ")

  $mysqlExe = Get-MySqlExe
  Write-Check "mysql.exe available" ($mysqlExe -ne "") $mysqlExe

  $dbPortOk = Test-Port "127.0.0.1" 3306
  Write-Check "Database port 3306 listening" $dbPortOk "127.0.0.1:3306"

  $screenGuardDbOk = Test-ScreenGuardDatabase $mysqlExe
  Write-Check "ScreenGuard database initialized" $screenGuardDbOk "database=screenguard user=screenguard"

  if ($OpenFirewall) {
    if (-not (Test-IsAdministrator)) {
      Write-Check "Firewall rules created" $false "请右键 PowerShell 选择“以管理员身份运行”，再执行 -OpenFirewall"
    } else {
      $firewallResults = @(
        (Open-FirewallPort "API" "TCP" 3000),
        (Open-FirewallPort "FLV" "TCP" 8000),
        (Open-FirewallPort "Discovery" "UDP" 39200),
        (Open-FirewallPort "RTMP" "TCP" 1935)
      )
      $firewallOk = -not ($firewallResults -contains $false)
      Write-Check "Firewall rules created" $firewallOk "TCP 3000/8000/1935, UDP 39200"
    }
  } else {
    Write-Check "Firewall check" $true "Run with -OpenFirewall as Administrator to add ScreenGuard rules"
  }
}

if ($Role -eq "Client" -or $Role -eq "Both") {
  Write-Host ""
  Write-Host "Client checks" -ForegroundColor Cyan

  if ($ServerIp) {
    Write-Check "Server API reachable" (Test-Port $ServerIp 3000) "$ServerIp:3000"
    Write-Check "Server FLV reachable" (Test-Port $ServerIp 8000) "$ServerIp:8000"
  } else {
    Write-Check "Server IP provided" $false "Use -ServerIp <service-ip> for client connectivity checks"
  }

  Write-Check "Hardware permission reminder" $true "Camera, microphone, and speaker must be available in Windows privacy settings"
}

Write-Host ""
Write-Host "If any required check is FAIL, fix it before installing ScreenGuard." -ForegroundColor Yellow
