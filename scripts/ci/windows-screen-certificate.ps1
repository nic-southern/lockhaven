# Checks that the SSH server in Windows accepts a certificate that can reach
# its screen ports and nothing else, and that a VNC server can share the screen
# on this computer only, without a password. Screen sessions rely on both.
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
# Windows Server 2025 lets only administrators and this group log in.
if (Get-LocalGroup -Name "OpenSSH Users" -ErrorAction SilentlyContinue) {
  Add-LocalGroupMember -Group "OpenSSH Users" -Member $user
}

# cmd passes the empty passphrase the same way in every PowerShell version.
cmd /c "`"$keygen`" -q -t ecdsa -b 384 -N `"`" -f ca"
cmd /c "`"$keygen`" -q -t ed25519 -N `"`" -f screen"
cmd /c "`"$keygen`" -q -t ed25519 -N `"`" -f shell"
& $keygen -q -s ca -I screen -n "lockhaven-screen:test" -V "-5m:+1h" -O clear -O permit-port-forwarding screen.pub
& $keygen -q -s ca -I shell -n "lockhaven-device:test" -V "-5m:+1h" shell.pub

$settings = Join-Path $env:ProgramData "ssh"
$data = Join-Path $settings "lockhaven"
# Files made in this folder take over its permissions. Setting them on the files
# afterwards would leave the SSH server unable to read them.
New-Item -ItemType Directory -Force -Path $data | Out-Null
icacls $data /inheritance:r /grant "*S-1-5-18:(OI)(CI)F" /grant "*S-1-5-32-544:(OI)(CI)F" | Out-Null
icacls $data /setowner "*S-1-5-32-544" | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $data "principals") | Out-Null
Copy-Item ca.pub (Join-Path $data "trusted_user_ca_keys")
$limits = 'restrict,port-forwarding,permitopen="127.0.0.1:3389",permitopen="127.0.0.1:5900",permitlisten="127.0.0.1:1",command="exit 1"'
[IO.File]::WriteAllText(
  (Join-Path $data "principals\$user"),
  "lockhaven-device:test`n$limits lockhaven-screen:test`n")
icacls $data /setowner "*S-1-5-32-544" /T | Out-Null
icacls $data /T

$config = Join-Path $settings "sshd_config"
$added = "TrustedUserCAKeys __PROGRAMDATA__/ssh/lockhaven/trusted_user_ca_keys`n" +
  "AuthorizedPrincipalsFile __PROGRAMDATA__/ssh/lockhaven/principals/%u`n" +
  "SyslogFacility LOCAL0`nLogLevel DEBUG2`n"
[IO.File]::WriteAllText($config, $added + [IO.File]::ReadAllText($config))
& (Join-Path $ssh "sshd.exe") -t
if ($LASTEXITCODE -ne 0) { throw "The SSH server rejected the settings." }
Start-Service sshd

# Remote Desktop, and a second port that must stay out of reach.
Set-ItemProperty "HKLM:\System\CurrentControlSet\Control\Terminal Server" fDenyTSConnections 0
Start-Service TermService

$vnc = Join-Path $work "vnc.msi"
Invoke-WebRequest "https://www.tightvnc.com/download/2.8.91/tightvnc-2.8.91-gpl-setup-64bit.msi" -OutFile $vnc
Write-Host "VNC package: $((Get-FileHash $vnc).Hash), signed by $((Get-AuthenticodeSignature $vnc).SignerCertificate.Subject)"
$install = Start-Process msiexec -Wait -PassThru -ArgumentList @(
  "/i", "`"$vnc`"", "/quiet", "/norestart", "ADDLOCAL=Server",
  "SERVER_REGISTER_AS_SERVICE=1", "SERVER_ADD_FIREWALL_EXCEPTION=0",
  "SET_USEVNCAUTHENTICATION=1", "VALUE_OF_USEVNCAUTHENTICATION=0",
  "SET_ALLOWLOOPBACK=1", "VALUE_OF_ALLOWLOOPBACK=1",
  "SET_LOOPBACKONLY=1", "VALUE_OF_LOOPBACKONLY=1",
  "SET_ACCEPTHTTPCONNECTIONS=1", "VALUE_OF_ACCEPTHTTPCONNECTIONS=0")
Write-Host "VNC install exit code: $($install.ExitCode)"
Start-Sleep -Seconds 5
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

# Opens a forward and names the service that answers behind it.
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
    $buffer = [byte[]]::new(64)
    try {
      if ($target -notlike "*:5900") {
        [byte[]]$hello = 3,0,0,19,14,224,0,0,0,0,0,1,0,8,0,3,0,0,0
        $stream.Write($hello, 0, $hello.Length)
        $count = $stream.Read($buffer, 0, 64)
        if ($count -gt 0 -and $buffer[0] -eq 3) { return "rdp" }
        return "closed"
      }
      $count = $stream.Read($buffer, 0, 12)
      if ($count -ne 12) { return "closed" }
      $stream.Write($buffer, 0, 12)
      # A count, then the sign-in types on offer. 1 means none is needed.
      $types = $stream.ReadByte()
      $offered = @(1..([Math]::Max($types, 1)) | ForEach-Object { $stream.ReadByte() })
      if ($types -gt 0 -and $offered -contains 1) { return "vnc without a password" }
      return "vnc, types $($offered -join ' ')"
    } catch { return "closed" } finally { $tcp.Close() }
  } finally {
    if (-not $process.HasExited) { $process.Kill() }
  }
}
$screen = Forwarded "127.0.0.1:5900"
Check "a screen certificate reaches VNC ($screen)" ($screen -eq "vnc without a password")
$listening = @(Get-NetTCPConnection -State Listen -LocalPort 5900 -ErrorAction SilentlyContinue |
  ForEach-Object LocalAddress)
Write-Host "VNC listens on: $($listening -join ', ')"
$address = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object IPAddress -ne "127.0.0.1")[0].IPAddress
$outside = [Net.Sockets.TcpClient]::new()
$open = $false
try {
  $outside.Connect($address, 5900)
  $outside.GetStream().ReadTimeout = 5000
  $open = $outside.GetStream().ReadByte() -eq [int][char]"R"
} catch { } finally { $outside.Close() }
Check "VNC does not answer on the network address" (-not $open)
$rdp = Forwarded "127.0.0.1:3389"
Check "a screen certificate reaches Remote Desktop ($rdp)" ($rdp -eq "rdp")
$third = Forwarded "127.0.0.1:8099"
Check "a screen certificate reaches no other port ($third)" ($third -eq "closed" -and -not $other.Pending())

$errors = Join-Path $work "listen.txt"
$listen = Start-Process $client -PassThru -NoNewWindow -RedirectStandardError $errors -ArgumentList (
  $options + @("-N", "-o", "ExitOnForwardFailure=yes", "-R", "9999:127.0.0.1:3389") + (Login screen))
$ended = $listen.WaitForExit(15000)
if (-not $ended) { $listen.Kill() }
$answer = "$(Get-Content $errors -Raw)".Trim()
Check "a screen certificate opens no port on the device ($answer)" ($ended -and $answer -match "forwarding failed")

$other.Stop()
if ($script:failed.Count -gt 0) {
  Get-Content (Join-Path $settings "logs\sshd.log") -ErrorAction SilentlyContinue |
    Select-String "cert|principal|permission|owner|denied|not allowed|refused|Failed|Accepted|error" |
    Select-Object -Last 60 | ForEach-Object Line
  throw "$($script:failed.Count) checks failed."
}
# Otherwise the last refused login decides how this script ends.
exit 0
