param(
  [string]$HostName = "127.0.0.1",
  [int]$Port = 3306,
  [string]$RootUser = "root",
  [string]$RootPassword = "",
  [string]$SqlFile = ""
)

$ErrorActionPreference = "Stop"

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

function Resolve-InitSql {
  param([string]$Requested)
  if ($Requested -and (Test-Path $Requested)) { return (Resolve-Path $Requested).Path }

  $scriptDir = Split-Path -Parent $MyInvocation.ScriptName
  $candidates = @(
    (Join-Path $scriptDir "init.sql"),
    (Join-Path (Get-Location) "init.sql"),
    (Join-Path $scriptDir "..\sql\init.sql"),
    (Join-Path $scriptDir "..\..\packages\server-app\sql\init.sql"),
    (Join-Path (Get-Location) "packages\server-app\sql\init.sql"),
    (Join-Path (Get-Location) "sql\init.sql")
  )

  foreach ($candidate in $candidates) {
    if (Test-Path $candidate) { return (Resolve-Path $candidate).Path }
  }
  throw "init.sql not found. Please specify the SQL file path with -SqlFile, for example: -SqlFile D:\\ScreenGuard\\init.sql"
}

function Read-PasswordIfNeeded {
  param([string]$Value)
  if ($Value) { return $Value }

  $secure = Read-Host "Enter MySQL/MariaDB root password. Press Enter if empty" -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try {
    return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  } finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
}

$mysqlExe = Get-MySqlExe
if (-not $mysqlExe) {
  throw "mysql.exe not found. Please install MySQL/MariaDB first, or add mysql.exe to PATH."
}

$initSql = Resolve-InitSql $SqlFile
$password = Read-PasswordIfNeeded $RootPassword

$tempSql = Join-Path $env:TEMP ("screenguard-init-{0}.sql" -f ([Guid]::NewGuid().ToString("N")))
$bootstrap = @"
CREATE DATABASE IF NOT EXISTS screenguard DEFAULT CHARACTER SET utf8mb4;
CREATE USER IF NOT EXISTS 'screenguard'@'localhost' IDENTIFIED BY 'sg_dev_2026';
CREATE USER IF NOT EXISTS 'screenguard'@'127.0.0.1' IDENTIFIED BY 'sg_dev_2026';
ALTER USER 'screenguard'@'localhost' IDENTIFIED BY 'sg_dev_2026';
ALTER USER 'screenguard'@'127.0.0.1' IDENTIFIED BY 'sg_dev_2026';
GRANT ALL PRIVILEGES ON screenguard.* TO 'screenguard'@'localhost';
GRANT ALL PRIVILEGES ON screenguard.* TO 'screenguard'@'127.0.0.1';
FLUSH PRIVILEGES;
"@

try {
  $fullSql = $bootstrap + "`r`n" + (Get-Content $initSql -Raw -Encoding UTF8)
  Set-Content -Path $tempSql -Value $fullSql -Encoding UTF8

  $args = @(
    "--host=$HostName",
    "--port=$Port",
    "--user=$RootUser",
    "--default-character-set=utf8mb4",
    "--binary-mode=1"
  )
  if ($password) { $args += "--password=$password" }

  Write-Host "ScreenGuard database initialization" -ForegroundColor Cyan
  Write-Host "mysql.exe: $mysqlExe"
  Write-Host "SQL: $initSql"
  Write-Host "Target: ${HostName}:${Port}"

  Get-Content $tempSql -Raw -Encoding UTF8 | & $mysqlExe @args
  if ($LASTEXITCODE -ne 0) {
    throw "mysql.exe failed with exit code $LASTEXITCODE. Please check root password and port 3306."
  }

  Write-Host "OK: screenguard database, user and tables initialized." -ForegroundColor Green
} finally {
  Remove-Item $tempSql -Force -ErrorAction SilentlyContinue
}
