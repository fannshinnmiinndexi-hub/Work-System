# Work Remote network probe, client side. Needs only Windows PowerShell; no Work, Node or Git.
# Start scripts/work-remote-probe.cjs on the host first; it prints the command to run here.
# Sends random bytes through the relay to the probe host and back. No Work data, nothing kept.
param(
  [Parameter(Mandatory = $true)][string]$Relay,
  [Parameter(Mandatory = $true)][string]$Route
)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$Relay = $Relay.TrimEnd('/')

function Post($Path, $Data, $Token) {
  $headers = @{}
  if ($Token) { $headers.Authorization = "Bearer $Token" }
  $body = if ($Data) { $Data | ConvertTo-Json -Compress } else { $null }
  Invoke-RestMethod -Uri "$Relay$Path" -Method Post -Headers $headers -Body $body -ContentType 'application/json' -TimeoutSec 20
}
function Frame($Bytes) {
  $buffer = New-Object byte[] $Bytes
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($buffer)
  [Convert]::ToBase64String($buffer).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}
$clock = [Diagnostics.Stopwatch]::new()

Write-Host "Relay: $Relay"
Write-Host "`n1. Reaching the relay (5 small requests)"
$times = foreach ($i in 1..5) { $clock.Restart(); [void](Post '/challenge'); $clock.ElapsedMilliseconds }
Write-Host ("   ms: " + ($times -join ', '))

Write-Host "`n2. Joining the probe host"
$token = (Post '/join' @{ route = $Route }).token
Write-Host "   joined"

try {
  Write-Host "`n3. Echo round trips (size: time)"
  $ms = 0; $last = 0
  foreach ($size in 100, 1000, 10000, 100000, 1000000, 4000000) {
    # Skip sizes the measured rate says would take over 10 s; the relay drops requests after 12 s.
    if ($last -ge 100000 -and $ms * $size / $last -gt 10000) {
      Write-Host ("   {0,9:N0} bytes: skipped, would take about {1:N0} s at this rate" -f $size, ($ms * $size / $last / 1000)); continue
    }
    $last = $size
    $frame = Frame $size
    $clock.Restart()
    try {
      [void](Post '/send' @{ frame = $frame } $token)
      do { $message = Post '/poll' $null $token } until ($message -and $message.type -eq 'frame')
    } catch {
      Write-Host ("   {0,9:N0} bytes: FAILED after {1} ms: {2}" -f $size, $clock.ElapsedMilliseconds, $_.Exception.Message)
      throw
    }
    $ms = $clock.ElapsedMilliseconds
    $ok = if ($message.frame -eq $frame) { 'ok' } else { 'MISMATCH' }
    $rate = if ($size -ge 100000) { '  (' + [math]::Round($size * 2 / 1MB / [math]::Max($ms, 1) * 1000, 2) + ' MB/s both ways)' } else { '' }
    Write-Host ("   {0,9:N0} bytes: {1,6} ms  {2}{3}" -f $size, $ms, $ok, $rate)
  }
  $typing = foreach ($i in 1..10) {
    $frame = Frame 200
    $clock.Restart()
    [void](Post '/send' @{ frame = $frame } $token)
    do { $message = Post '/poll' $null $token } until ($message -and $message.type -eq 'frame')
    $clock.ElapsedMilliseconds
  }
  $sorted = $typing | Sort-Object
  Write-Host ("   10 keystroke-sized trips, ms: " + ($typing -join ', ') + "  (median " + $sorted[5] + ")")

  Write-Host "`n4. An idle long poll (should return empty after about 4 s)"
  $clock.Restart()
  $idle = Post '/poll' $null $token
  Write-Host ("   returned after {0} ms, {1}" -f $clock.ElapsedMilliseconds, $(if ($idle.type) { 'with data: ' + $idle.type } else { 'empty, ok' }))
} finally {
  try { [void](Post '/leave' $null $token) } catch {}
}
Write-Host "`nDone. Copy everything above into the chat."
