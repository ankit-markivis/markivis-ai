# Creates the app role, the dev + test databases and the pgvector extension. Safe to run again.
# Reads PG_SUPERUSER_PASSWORD, DATABASE_URL and DATABASE_URL_TEST from the repo-root .env. Prints no secrets.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $root '.env'
if (-not (Test-Path $envFile)) { throw ".env not found. Copy .env.example to .env and fill it in." }

$cfg = @{}
Get-Content $envFile | Where-Object { $_ -match '^\s*([A-Z_]+)=(.*)$' } | ForEach-Object { $cfg[$Matches[1]] = $Matches[2] }
foreach ($k in 'PG_SUPERUSER_PASSWORD', 'DATABASE_URL', 'DATABASE_URL_TEST') { if (-not $cfg[$k]) { throw "$k is missing in .env" } }

$psql = 'C:\Program Files\PostgreSQL\17\bin\psql.exe'
if (-not (Test-Path $psql)) { throw "psql not found at $psql (PostgreSQL 17 not installed?)" }

function Get-DbUrlPart([string]$url) {
  $u = [Uri]$url
  $user, $pass = $u.UserInfo.Split(':', 2)
  [pscustomobject]@{ User = $user; Password = [Uri]::UnescapeDataString($pass); Db = $u.AbsolutePath.TrimStart('/'); Port = $u.Port }
}
$app = Get-DbUrlPart $cfg['DATABASE_URL']
$test = Get-DbUrlPart $cfg['DATABASE_URL_TEST']
if ($app.User -notmatch '^[a-z_][a-z0-9_]*$') { throw 'Unexpected role name in DATABASE_URL' }
foreach ($db in $app.Db, $test.Db) { if ($db -notmatch '^[a-z_][a-z0-9_]*$') { throw "Unexpected database name: $db" } }

$env:PGPASSWORD = $cfg['PG_SUPERUSER_PASSWORD']  # process-scoped only
function Invoke-Sql([string]$db, [string]$sql) {
  $out = $sql | & $psql -X -q -v ON_ERROR_STOP=1 -h localhost -p $app.Port -U postgres -d $db -tA
  if ($LASTEXITCODE -ne 0) { throw "psql failed on $db" }
  $out
}

try {
  $pw = $app.Password.Replace("'", "''")
  # CREATEDB only so `prisma migrate dev` can create its throwaway shadow database (dev machine only).
  Invoke-Sql 'postgres' @"
DO `$`$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '$($app.User)') THEN
    CREATE ROLE $($app.User) LOGIN CREATEDB PASSWORD '$pw';
  ELSE
    ALTER ROLE $($app.User) LOGIN CREATEDB PASSWORD '$pw';
  END IF;
END `$`$;
"@ | Out-Null

  foreach ($db in $app.Db, $test.Db) {
    $exists = Invoke-Sql 'postgres' "SELECT 1 FROM pg_database WHERE datname = '$db';"
    if (-not $exists) { Invoke-Sql 'postgres' "CREATE DATABASE $db OWNER $($app.User) ENCODING 'UTF8';" | Out-Null; "created database $db" }
    else { "database $db exists" }
    Invoke-Sql $db "REVOKE CREATE ON SCHEMA public FROM PUBLIC; GRANT ALL ON SCHEMA public TO $($app.User);" | Out-Null
    # pgvector is not a trusted extension: only the superuser may create it. Needed from Phase 6 (RAG) on.
    try {
      Invoke-Sql $db "CREATE EXTENSION IF NOT EXISTS vector;" 2>$null | Out-Null
      $v = Invoke-Sql $db "SELECT extversion FROM pg_extension WHERE extname = 'vector';"
      $d = Invoke-Sql $db "SELECT '[1,2,3]'::vector <=> '[1,2,4]'::vector < 0.01;"
      "  pgvector $v in $db (cosine check: $d)"
    } catch {
      Write-Warning "pgvector could not be enabled in $db. On Windows 11 this is usually Smart App Control blocking the self-built vector.dll. See docs/architecture/environment-audit.md section 9. Phases 1-5 do not need it."
    }
  }
} finally {
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
}
