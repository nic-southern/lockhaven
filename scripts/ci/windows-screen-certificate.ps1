# Checks that the SSH server in Windows accepts a certificate that can reach
# one local port and nothing else. Remote desktop sessions rely on that.
# It changes this computer's SSH settings, so run it only on a CI machine.
$ErrorActionPreference = "Stop"
if (-not $env:CI) { throw "Run this only on a CI machine." }

$work = Join-Path $env:RUNNER_TEMP "screen-certificate"
New-Item -ItemType Directory -Force -Path $work | Out-Null
Set-Location $work

if (-not (Get-Service sshd -ErrorAction SilentlyContinue)) {
  Get-WindowsCapability -Online -Name "OpenSSH.Server*" |
    Add-WindowsCapability -Online | Out-Null
}
# The first start writes the default settings and host keys.
Start-Service sshd
Stop-Service sshd

$ssh = Join-Path $env:SystemRoot "System32\OpenSSH"
$keygen = Join-Path $ssh "ssh-keygen.exe"
$client = Join-Path $ssh "ssh.exe"
& $client -V

$user = "screentest"
$password = ConvertTo-SecureString ("Aa1!" + [guid]::NewGuid()) -AsPlainText -Force
New-LocalUser -Name $user -Password $password | Out-Null
Add-LocalGroupMember -SID "S-1-5-32-545" -Member $user -ErrorAction SilentlyContinue

# cmd passes the empty passphrase the same way in every PowerShell version.
cmd /c "`"$keygen`" -q -t ecdsa -b 384 -N `"`" -f ca"
cmd /c "`"$keygen`" -q -t ed25519 -N `"`" -f screen"
cmd /c "`"$keygen`" -q -t ed25519 -N `"`" -f shell"
& $keygen -q -s ca -I screen -n "lockhaven-screen:test" -V "-5m:+1h" -O clear -O permit-port-forwarding screen.pub
& $keygen -q -s ca -I shell -n "lockhaven-device:test" -V "-5m:+1h" shell.pub

$settings = Join-Path $env:ProgramData "ssh"
$data = Join-Path $settings "lockhaven"
New-Item -ItemType Directory -Force -Path (Join-Path $data "principals") | Out-Null
Copy-Item ca.pub (Join-Path $data "trusted_user_ca_keys")
$limits = 'restrict,port-forwarding,permitopen="127.0.0.1:3389",permitlisten="127.0.0.1:1",command="exit 1"'
[IO.File]::WriteAllText(
  (Join-Path $data "principals\$user"),
  "lockhaven-device:test`n$limits lockhaven-screen:test`n")
icacls $data /inheritance:r /grant "*S-1-5-18:(OI)(CI)F" /grant "*S-1-5-32-544:(OI)(CI)F" /T | Out-Null

$config = Join-Path $settings "sshd_config"
$added = "TrustedUserCAKeys __PROGRAMDATA__/ssh/lockhaven/trusted_user_ca_keys`n" +
  "AuthorizedPrincipalsFile __PROGRAMDATA__/ssh/lockhaven/principals/%u`n"
[IO.File]::WriteAllText($config, $added + [IO.File]::ReadAllText($config))
& (Join-Path $ssh "sshd.exe") -t
if ($LASTEXITCODE -ne 0) { throw "The SSH server rejected the settings." }
Start-Service sshd

# Remote Desktop, and a second port that must stay out of reach.
Set-ItemProperty "HKLM:\System\CurrentControlSet\Control\Terminal Server" fDenyTSConnections 0
Start-Service TermService
$other = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 8099)
$other.Start()

$options = @(
  "-F", "none", "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes",
  "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=NUL",
  "-o", "LogLevel=ERROR", "-o", "ConnectTimeout=10"
)
function Login($key) {
  @("-i", $key, "-o", "CertificateFile=$key-cert.pub", "$user@127.0.0.1")
}
$script:failed = @()
function Check($name, $passed) {
  if ($passed) { Write-Host "ok      $name" }
  else { Write-Host "FAILED  $name"; $script:failed += $name }
}

$out = & $client @options (Login shell) "echo reached" 2>&1 | Out-String
Check "a normal certificate runs a command" ($out -match "reached")
$out = & $client @options (Login screen) "echo reached" 2>&1 | Out-String
Check "a screen certificate runs no command" ($out -notmatch "reached")

# Opens a forward and reports whether the first bytes of RDP come back.
function Forwarded($target) {
  $local = Get-Random -Minimum 20000 -Maximum 40000
  $arguments = $options + @("-N", "-L", "127.0.0.1:${local}:$target") + (Login screen)
  $process = Start-Process $client -ArgumentList $arguments -PassThru -NoNewWindow
  try {
    Start-Sleep -Seconds 4
    if ($process.HasExited) { return "login failed" }
    $tcp = [Net.Sockets.TcpClient]::new("127.0.0.1", $local)
    $stream = $tcp.GetStream()
    $stream.ReadTimeout = 5000
    [byte[]]$hello = 3,0,0,19,14,224,0,0,0,0,0,1,0,8,0,3,0,0,0
    $stream.Write($hello, 0, $hello.Length)
    $buffer = [byte[]]::new(64)
    try { $count = $stream.Read($buffer, 0, 64) } catch { $count = 0 }
    $tcp.Close()
    if ($count -gt 0 -and $buffer[0] -eq 3) { return "rdp" }
    return "closed"
  } finally {
    if (-not $process.HasExited) { $process.Kill() }
  }
}
$rdp = Forwarded "127.0.0.1:3389"
Check "a screen certificate reaches Remote Desktop ($rdp)" ($rdp -eq "rdp")
$null = Forwarded "127.0.0.1:8099"
Check "a screen certificate reaches no other port" (-not $other.Pending())

$listen = Start-Process $client -PassThru -NoNewWindow -ArgumentList (
  $options + @("-N", "-o", "ExitOnForwardFailure=yes", "-R", "9999:127.0.0.1:3389") + (Login screen))
Check "a screen certificate opens no port on the device" ($listen.WaitForExit(15000) -and $listen.ExitCode -ne 0)
if (-not $listen.HasExited) { $listen.Kill() }

$other.Stop()
if ($script:failed.Count -gt 0) {
  Get-WinEvent -LogName "OpenSSH/Operational" -MaxEvents 30 -ErrorAction SilentlyContinue |
    ForEach-Object { $_.Message }
  throw "$($script:failed.Count) checks failed."
}
