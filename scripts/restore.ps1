# Restores a backup made by backup.ps1.
#
#   scripts\restore.ps1 -Backup backups\<dir> -Verify
#       Safe check: restores into a throwaway database "<db>_restore_check", compares every table's row count
#       with the manifest, checks the file archive, then drops the throwaway database. Touches nothing else.
#
#   scripts\restore.ps1 -Backup backups\<dir> -Target <database> -Files <folder> -IUnderstandThisReplacesData
#       Real restore into an EMPTY database you created, and files into an EMPTY folder. It refuses a database
#       that has tables or a folder that has files: restore never overwrites. Point the app at them afterwards.
param(
  [Parameter(Mandatory)][string]$Backup,
  [switch]$Verify,
  [string]$Target,
  [string]$Files,
  [switch]$IUnderstandThisReplacesData,
  [switch]$Keep
)
. (Join-Path $PSScriptRoot 'backup-common.ps1')

$manifest = Get-Content (Join-Path $Backup 'manifest.json') -Raw | ConvertFrom-Json
$dump = Join-Path $Backup 'db.dump'
if ((Get-FileHash $dump -Algorithm SHA256).Hash -ne $manifest.dump.sha256) { throw 'db.dump does not match its manifest checksum' }
$zip = Join-Path $Backup 'files.zip'
if ($manifest.files.count -gt 0 -and (Get-FileHash $zip -Algorithm SHA256).Hash -ne $manifest.files.sha256) { throw 'files.zip does not match its manifest checksum' }

$cfg = Read-DotEnv
$conn = Get-DbUrlPart $cfg['DATABASE_URL']

if ($Verify) {
  $Target = "$($manifest.database)_restore_check"
} elseif (-not $Target -or -not $Files -or -not $IUnderstandThisReplacesData) {
  throw 'Use -Verify, or give -Target, -Files and -IUnderstandThisReplacesData for a real restore.'
}
if ($Target -notmatch '^[a-z_][a-z0-9_]*$') { throw 'Unexpected target database name' }
if (-not $Verify -and $Target -eq $conn.Db) { throw "Refusing to restore over the live database $Target. Restore into a new database, then point DATABASE_URL at it." }

$env:PGPASSWORD = $conn.Password  # process-scoped only
$created = $false
try {
  $exists = Invoke-Psql $conn 'postgres' "SELECT 1 FROM pg_database WHERE datname = '$Target';"
  if ($Verify) {
    if ($exists) { throw "$Target already exists (an earlier check was kept?). Drop it first." }
    Invoke-Psql $conn 'postgres' "CREATE DATABASE $Target ENCODING 'UTF8';" | Out-Null
    $created = $true
  } else {
    if (-not $exists) { throw "Create the empty database $Target first (owner: $($conn.User))." }
    $tables = Invoke-Psql $conn $Target "SELECT count(*) FROM pg_tables WHERE schemaname = 'public';"
    if ([int]$tables -gt 0) { throw "$Target is not empty; restore never overwrites." }
  }

  & "$PgBin\pg_restore.exe" -h $conn.Host -p $conn.Port -U $conn.User -d $Target --no-owner --no-privileges --exit-on-error $dump
  if ($LASTEXITCODE -ne 0) { throw 'pg_restore failed' }

  $bad = @()
  $restored = @{}
  foreach ($line in (Get-RowCounts $conn $Target)) { $k, $v = $line.Split('=', 2); $restored[$k] = [int64]$v }
  foreach ($p in $manifest.rowCounts.PSObject.Properties) {
    if ($restored[$p.Name] -ne [int64]$p.Value) { $bad += "$($p.Name): expected $($p.Value), restored $($restored[$p.Name])" }
  }
  if ($bad) { throw "Row counts differ:`n$($bad -join "`n")" }
  "Database OK: $($restored.Count) tables, row counts match the manifest."

  if ($manifest.files.count -gt 0) {
    $dest = if ($Verify) { Join-Path ([IO.Path]::GetTempPath()) "restore-check-$([guid]::NewGuid())" } else { $Files }
    if (-not $Verify -and (Test-Path $dest) -and (Get-ChildItem $dest -Force | Select-Object -First 1)) { throw "$dest is not empty; restore never overwrites." }
    Expand-Archive $zip -DestinationPath $dest
    $n = @(Get-ChildItem $dest -File -Recurse | Where-Object Name -ne '.gitkeep').Count
    if ($Verify) { Remove-Item $dest -Recurse -Force }
    if ($n -ne $manifest.files.count) { throw "Files: expected $($manifest.files.count), got $n" }
    "Files OK: $n files."
  }
  if (-not $Verify) { "Restored into $Target and $Files. Point DATABASE_URL and STORAGE_DIR at them, then run pnpm db:migrate (no-op if current)." }
} finally {
  if ($created -and -not $Keep) { Invoke-Psql $conn 'postgres' "DROP DATABASE IF EXISTS $Target;" | Out-Null; "Dropped $Target." }
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
}
