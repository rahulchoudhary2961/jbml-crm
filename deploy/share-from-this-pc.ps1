# Share the test app from this PC with a public link (dummy data only).
#
# Starts the Docker stack (web, API, PostgreSQL) and a free Cloudflare quick tunnel,
# then prints the public link. Run it again after the PC restarts or sleeps: the
# quick tunnel stops then, and each run gives a new link.
#
# Needs: Docker Desktop running, deploy/.env (see .env.example), the images
# jbml-api and jbml-web built, and cloudflared installed.
#
# Usage (PowerShell, from the repo root):  .\deploy\share-from-this-pc.ps1
# Stop sharing: press Ctrl+C in this window. Stop the app: docker compose -f deploy/docker-compose.yml down

$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

if (-not (Test-Path '.env')) { throw 'deploy/.env is missing. Copy .env.example to .env and set both passwords.' }

Write-Host 'Starting web, API and database...'
docker compose up -d
if ($LASTEXITCODE -ne 0) { throw 'docker compose failed. Is Docker Desktop running?' }

# Wait until the web app answers locally.
$ready = $false
for ($i = 0; $i -lt 60; $i++) {
  try {
    $r = Invoke-WebRequest -Uri 'http://localhost/signin' -UseBasicParsing -TimeoutSec 3
    if ($r.StatusCode -eq 200) { $ready = $true; break }
  } catch { Start-Sleep -Seconds 2 }
}
if (-not $ready) { throw 'The web app did not start on http://localhost. Check: docker compose logs web' }

$cloudflared = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
if (-not $cloudflared) { $cloudflared = 'C:\Program Files (x86)\cloudflared\cloudflared.exe' }
if (-not (Test-Path $cloudflared)) { throw 'cloudflared is not installed: winget install Cloudflare.cloudflared' }

Write-Host 'Opening the public tunnel. The link appears below (...trycloudflare.com). Keep this window open.'
# cloudflared logs to stderr; in Windows PowerShell 5.1 that would stop the script under 'Stop'.
$ErrorActionPreference = 'Continue'
& $cloudflared tunnel --no-autoupdate --url http://localhost:80 2>&1 | ForEach-Object {
  $line = "$_"
  if ($line -match 'https://[a-z0-9-]+\.trycloudflare\.com') {
    Write-Host ''
    Write-Host "  Public link: $($Matches[0])" -ForegroundColor Green
    Write-Host '  Share it with anyone. It works while this PC is on and this window stays open.'
    Write-Host ''
  } elseif ($line -match 'ERR') {
    Write-Host $line -ForegroundColor DarkYellow
  }
}
