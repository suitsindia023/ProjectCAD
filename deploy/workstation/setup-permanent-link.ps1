<#
.SYNOPSIS
  Pattern CAD - set up (or remove) a permanent Cloudflare link on your own domain.

.DESCRIPTION
  Do this once, after the domain is added to your Cloudflare account:
    1. In the Cloudflare dashboard open Zero Trust > Networks > Tunnels and
       create a tunnel (type Cloudflared), named for example "pattern-cad".
    2. Copy the token Cloudflare shows (the long text after "--token" in the
       install command). You do not need to run that install command.
    3. Add a Public Hostname, e.g. cad.yourdomain.com, with
       Service type HTTP and URL 127.0.0.1:8080.
    4. Run this script and paste the hostname and the token.

  After that, "Share Pattern CAD online (Cloudflare)" uses the permanent link.
  Run this script again and choose R to go back to temporary links.
  The token is kept in %LOCALAPPDATA%\PatternCAD\workstation (never in the project folder).
#>
# ASCII only: Windows PowerShell 5.1 reads BOM-less scripts as ANSI.
$ErrorActionPreference = "Stop"
$Data = Join-Path $env:LOCALAPPDATA "PatternCAD\workstation"
$HostFile = Join-Path $Data "tunnel-hostname.txt"
$TokenFile = Join-Path $Data "tunnel-token.txt"
New-Item -ItemType Directory -Force -Path $Data | Out-Null

function Say([string]$m) { Write-Host "[pattern-cad] $m" }
function Fail([string]$m) { Write-Host "[pattern-cad] $m" -ForegroundColor Red; exit 1 }

if (Test-Path $HostFile) {
    $current = (Get-Content -Raw $HostFile).Trim()
    Write-Host "A permanent link is set up: https://$current"
    $c = Read-Host "Press Enter to replace it, or type R to remove it (back to temporary links)"
    if ($c -match "^[Rr]") {
        Remove-Item -Force -ErrorAction SilentlyContinue $HostFile, $TokenFile
        Say "Removed. Sharing will use temporary trycloudflare.com links again."
        exit 0
    }
}

Write-Host ""
$h = (Read-Host "Public hostname you added in Cloudflare (for example cad.yourdomain.com)").Trim().ToLower()
$h = $h -replace "^https?://", "" -replace "/.*$", ""
if ($h -notmatch "^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$") { Fail "That does not look like a host name: $h" }

Write-Host ""
Write-Host "Paste the tunnel token (right-click pastes in this window), then press Enter."
$t = (Read-Host "Token").Trim()
$t = $t -replace "^.*--token\s+", ""
if ($t -notmatch "^[A-Za-z0-9_\-=+/]{40,}$") { Fail "That does not look like a Cloudflare tunnel token." }

Set-Content -Path $HostFile -Value $h -Encoding ascii -NoNewline
Set-Content -Path $TokenFile -Value $t -Encoding ascii -NoNewline
try {
    # Only this Windows user may read the token.
    icacls $TokenFile /inheritance:r /grant:r "$($env:USERNAME):(R,W)" | Out-Null
} catch { }
Say "Saved. Next time, double-click 'Share Pattern CAD online (Cloudflare)' - it will use https://$h"
