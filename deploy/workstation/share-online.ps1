<#
.SYNOPSIS
  Pattern CAD - share this computer's Pattern CAD online through a Cloudflare quick tunnel.

.DESCRIPTION
  Start Pattern CAD first (Start Pattern CAD (no Docker).cmd), then run this.
  It sets a visitor password, starts a free Cloudflare quick tunnel
  (no Cloudflare account needed) and shows a https://....trycloudflare.com
  link to share. Visitors must enter the password (any user name).

  The link is temporary: it changes every time and stops working when this
  window is closed. After setup-permanent-link.ps1 it uses your own permanent
  link (a named tunnel in your Cloudflare account) instead. Closing this window also removes the password, so the
  server goes back to "this computer only".

  First run downloads cloudflared.exe from Cloudflare's GitHub releases into
  .workstation\bin. Internal prototype: do not share customer data this way.
#>
[CmdletBinding()]
param([int]$Port = 8080)

# ASCII only: Windows PowerShell 5.1 reads BOM-less scripts as ANSI.
$ErrorActionPreference = "Stop"
$Root = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$Ws = Join-Path $Root ".workstation"
$Bin = Join-Path $Ws "bin"
$Data = Join-Path $env:LOCALAPPDATA "PatternCAD\workstation"
$PwFile = Join-Path $Data "tunnel-password.txt"
$HostFile = Join-Path $Data "tunnel-hostname.txt"
$TokenFile = Join-Path $Data "tunnel-token.txt"
$Named = (Test-Path $HostFile) -and (Test-Path $TokenFile)
$TunLog = Join-Path $Ws "tunnel.log"
$Download = "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe"

function Say([string]$m) { Write-Host "[pattern-cad] $m" }
function Fail([string]$m) { Write-Host "[pattern-cad] $m" -ForegroundColor Red; exit 1 }

# 1. Pattern CAD must already be running on this computer.
try {
    Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 "http://127.0.0.1:$Port/health" | Out-Null
} catch {
    Fail "Pattern CAD is not running. Double-click 'Start Pattern CAD (no Docker).cmd' first, then run this again."
}

# 2. Find or fetch cloudflared.
$Cf = (Get-Command cloudflared -ErrorAction SilentlyContinue).Source
if (-not $Cf) {
    $Cf = Join-Path $Bin "cloudflared.exe"
    if (-not (Test-Path $Cf)) {
        Say "Downloading cloudflared from Cloudflare (first time only, about 60 MB)..."
        New-Item -ItemType Directory -Force -Path $Bin | Out-Null
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
        $ProgressPreference = "SilentlyContinue"
        try {
            Invoke-WebRequest -UseBasicParsing $Download -OutFile "$Cf.part"
            Move-Item -Force "$Cf.part" $Cf
        } catch {
            Remove-Item -Force -ErrorAction SilentlyContinue "$Cf.part"
            Fail "Could not download cloudflared: $($_.Exception.Message)"
        }
        $sig = Get-AuthenticodeSignature $Cf
        if ($sig.Status -ne "Valid" -or $sig.SignerCertificate.Subject -notmatch "Cloudflare") {
            Remove-Item -Force $Cf
            Fail "The downloaded cloudflared.exe is not signed by Cloudflare - removed it."
        }
    }
}

# 3. Visitor password.
Write-Host ""
Write-Host "Choose the password visitors will type (at least 8 characters)."
Write-Host "Press Enter on its own to make one up for you."
$pw = Read-Host "Password"
if ([string]::IsNullOrWhiteSpace($pw)) {
    $chars = "abcdefghjkmnpqrstuvwxyz23456789".ToCharArray()
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    $bytes = New-Object byte[] 12
    $rng.GetBytes($bytes)
    $pw = -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
}
$pw = $pw.Trim()
if ($pw.Length -lt 8) { Fail "The password must be at least 8 characters." }
New-Item -ItemType Directory -Force -Path $Data | Out-Null
Set-Content -Path $PwFile -Value $pw -Encoding ascii -NoNewline

# 4. Start the tunnel and show the link.
$proc = $null
try {
    if (Test-Path $TunLog) { Remove-Item -Force $TunLog }
    $url = $null
    if ($Named) {
        $own = (Get-Content -Raw $HostFile).Trim()
        Say "Starting your permanent Cloudflare link (https://$own)..."
        # The token goes through the environment, not the command line.
        $env:TUNNEL_TOKEN = (Get-Content -Raw $TokenFile).Trim()
        $proc = Start-Process -FilePath $Cf -PassThru -NoNewWindow `
            -ArgumentList @("tunnel", "--no-autoupdate", "--logfile", "`"$TunLog`"", "run") `
            -RedirectStandardError (Join-Path $Ws "tunnel.err.log")
        Remove-Item Env:TUNNEL_TOKEN
        for ($i = 0; $i -lt 60 -and -not $url; $i++) {
            Start-Sleep -Seconds 1
            if ($proc.HasExited) { break }
            if ((Test-Path $TunLog) -and (Select-String -Path $TunLog -Pattern "Registered tunnel connection" -Quiet)) {
                $url = "https://$own"
            }
        }
        if (-not $url) { Fail "The permanent link did not start (check the token with setup-permanent-link). See $TunLog" }
    } else {
        Say "Starting the Cloudflare tunnel..."
        $proc = Start-Process -FilePath $Cf -PassThru -NoNewWindow `
            -ArgumentList @("tunnel", "--no-autoupdate", "--url", "http://127.0.0.1:$Port", "--logfile", "`"$TunLog`"") `
            -RedirectStandardError (Join-Path $Ws "tunnel.err.log")
        for ($i = 0; $i -lt 60 -and -not $url; $i++) {
            Start-Sleep -Seconds 1
            if ($proc.HasExited) { break }
            if (Test-Path $TunLog) {
                $m = Select-String -Path $TunLog -Pattern "https://[a-z0-9-]+\.trycloudflare\.com" | Select-Object -First 1
                if ($m) { $url = $m.Matches[0].Value }
            }
        }
    }
    if (-not $url) { Fail "The tunnel did not start. See $TunLog" }
    try { Set-Clipboard -Value $url } catch { }

    Write-Host ""
    Write-Host "  Pattern CAD is online:" -ForegroundColor Yellow
    Write-Host "    Link:      $url" -ForegroundColor Yellow
    Write-Host "    Password:  $pw   (any user name)" -ForegroundColor Yellow
    Write-Host ""
    Write-Host "  The link is copied. Send the link and password to the people you choose."
    if (-not $Named) { Write-Host "  It may take up to a minute before the link opens." }
    Write-Host "  Keep this window open. Close it (or press Ctrl+C) to stop sharing."
    Write-Host ""
    Wait-Process -Id $proc.Id
} finally {
    if ($proc -and -not $proc.HasExited) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
    Remove-Item -Force -ErrorAction SilentlyContinue $PwFile
    Say "Sharing stopped. Pattern CAD is back to this computer only."
}
