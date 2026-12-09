# Shared by backup.ps1 and restore.ps1. Reads the repo-root .env; prints no secrets.
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
$PgBin = 'C:\Program Files\PostgreSQL\17\bin'
foreach ($exe in 'psql', 'pg_dump', 'pg_restore') { if (-not (Test-Path "$PgBin\$exe.exe")) { throw "$exe.exe not found in $PgBin" } }

function Read-DotEnv {
  $file = Join-Path $Root '.env'
  if (-not (Test-Path $file)) { throw '.env not found' }
  $cfg = @{}
  Get-Content $file | Where-Object { $_ -match '^\s*([A-Z_]+)=(.*)$' } | ForEach-Object { $cfg[$Matches[1]] = $Matches[2] }
  $cfg
}

function Get-DbUrlPart([string]$url) {
  $u = [Uri]$url
  $user, $pass = $u.UserInfo.Split(':', 2)
  $db = $u.AbsolutePath.TrimStart('/')
  if ($db -notmatch '^[a-z_][a-z0-9_]*$' -or $user -notmatch '^[a-z_][a-z0-9_]*$') { throw 'Unexpected database or role name in the URL' }
  [pscustomobject]@{ User = $user; Password = [Uri]::UnescapeDataString($pass); Db = $db; Host = $u.Host; Port = $u.Port }
}

function Get-StorageDir($cfg) {
  if ($cfg['STORAGE_DIR']) { return $cfg['STORAGE_DIR'] }
  Join-Path $Root 'storage\documents'
}

function Invoke-Psql($conn, [string]$db, [string]$sql) {
  $out = $sql | & "$PgBin\psql.exe" -X -q -v ON_ERROR_STOP=1 -h $conn.Host -p $conn.Port -U $conn.User -d $db -tA
  if ($LASTEXITCODE -ne 0) { throw "psql failed on $db" }
  $out
}

# Exact row count of every table in the public schema, as "table=count" lines (sorted).
function Get-RowCounts($conn, [string]$db) {
  $tables = Invoke-Psql $conn $db "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1;"
  $sql = ($tables | ForEach-Object { "SELECT '$_=' || count(*) FROM public.""$_""" }) -join ' UNION ALL '
  if (-not $sql) { return @() }
  Invoke-Psql $conn $db "$sql ORDER BY 1;"
}
