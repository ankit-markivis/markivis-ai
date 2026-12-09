# Backs up the app database (pg_dump custom format) and the file storage (documents + generated images).
# Usage: scripts\backup.ps1 [-OutDir backups] [-StorageDir <folder>]   (StorageDir defaults to STORAGE_DIR from .env)
# Writes <OutDir>\<db>-<UTC timestamp>\ with db.dump, files.zip and manifest.json (sizes, SHA-256, row counts).
# Read-only for the database. Run restore.ps1 -Verify on the result to prove it restores.
param([string]$OutDir = (Join-Path (Split-Path -Parent $PSScriptRoot) 'backups'), [string]$StorageDir)
. (Join-Path $PSScriptRoot 'backup-common.ps1')

$cfg = Read-DotEnv
$conn = Get-DbUrlPart $cfg['DATABASE_URL']
$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ')
$dir = Join-Path $OutDir "$($conn.Db)-$stamp"
New-Item -ItemType Directory -Force $dir | Out-Null

$env:PGPASSWORD = $conn.Password  # process-scoped only
try {
  # shortcut: counts are taken right after the dump, not in its snapshot; a busy system can differ slightly. Stop the API for an exact match.
  & "$PgBin\pg_dump.exe" -h $conn.Host -p $conn.Port -U $conn.User -d $conn.Db -Fc --no-owner --no-privileges -f (Join-Path $dir 'db.dump')
  if ($LASTEXITCODE -ne 0) { throw 'pg_dump failed' }
  $counts = Get-RowCounts $conn $conn.Db
} finally {
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
}

$storage = if ($StorageDir) { $StorageDir } else { Get-StorageDir $cfg }
$files = 0
$s3 = (-not $StorageDir) -and ($cfg['STORAGE_BACKEND'] -eq 's3')
if ($s3) {
  # Files live in the S3 bucket, not on this machine: protect them with bucket versioning / replication (see docs/deployment/aws.md).
  Write-Warning "STORAGE_BACKEND=s3: files are in the bucket and are NOT part of this backup (database only)."
} elseif (Test-Path $storage) {
  $items = Get-ChildItem $storage -File -Recurse | Where-Object Name -ne '.gitkeep'
  $files = @($items).Count
  if ($files) { Compress-Archive -Path (Join-Path $storage '*') -DestinationPath (Join-Path $dir 'files.zip') -CompressionLevel Optimal }
}

$manifest = [ordered]@{
  database = $conn.Db
  createdAt = (Get-Date).ToUniversalTime().ToString('o')
  dump = @{ bytes = (Get-Item (Join-Path $dir 'db.dump')).Length; sha256 = (Get-FileHash (Join-Path $dir 'db.dump') -Algorithm SHA256).Hash }
  files = @{ backend = $(if ($s3) { 's3' } else { 'local' }); count = $files; sha256 = if ($files) { (Get-FileHash (Join-Path $dir 'files.zip') -Algorithm SHA256).Hash } else { $null } }
  rowCounts = [ordered]@{}
}
foreach ($line in $counts) { $k, $v = $line.Split('=', 2); $manifest.rowCounts[$k] = [int64]$v }
$manifest | ConvertTo-Json -Depth 4 | Set-Content -Encoding utf8 (Join-Path $dir 'manifest.json')
"Backup written to $dir ($($manifest.rowCounts.Count) tables, $files files)"
