#requires -Version 5.1
# Run from a verified, extracted validation kit, in a fresh non-elevated test account.
[CmdletBinding()]
param([switch]$Run, [switch]$Interactive, [switch]$ShortCheck, [switch]$Release,
    [ValidateRange(0,1440)][int]$SoakMinutes = 0, [switch]$RequireSigned)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Windows x64 required. No changes made.' }
$reportPath = Join-Path $PSScriptRoot ("TablePilot-{0:yyyyMMdd-HHmmss}-{1}.json" -f (Get-Date),[guid]::NewGuid().ToString('N').Substring(0,6))
$report = [ordered]@{
    version = ''; mode = 'preflight'; result = 'FAIL'; build = ''; webView2 = ''
    checks = @(); failedStep = ''; cleanup = 'not installed'; manual = 'not performed'
    setupSignature = ''; setupSigner = ''; setupSignerThumbprint = ''
    setupTimestamp = ''; setupTimestampThumbprint = ''; appSignature = ''
    appSigner = ''; appSignerThumbprint = ''; appTimestamp = ''
    appTimestampThumbprint = ''; soakMinutes = $SoakMinutes
    samples = 0; peakWorkingSetMiB = 0; peakHandles = 0; longPaths = 'unknown'
    webView2Samples = 0; peakWebView2Processes = 0; peakWebView2WorkingSetMiB = 0
    peakWebView2Handles = 0
    windowRecovery = 'not performed'; windowRestoreMs = @()
    webView2ProcessesAfterRestore = @(); scenarioResults = [ordered]@{}
    releaseAcceptance = 'not requested'
}
$owned = $false
$step = 'preflight'
function Check([bool]$ok, [string]$label) {
    if (!$ok) { $script:step = $label; throw $label }
    $script:report.checks += $label
    Write-Host "[OK] $label"
}
function Wait-Check([scriptblock]$test, [string]$label) {
    $script:step = $label
    $watch = [Diagnostics.Stopwatch]::StartNew()
    do {
        if (& $test) { Check $true $label; return }
        Start-Sleep -Milliseconds 500
    } while ($watch.Elapsed.TotalSeconds -lt 45)
    Check $false $label
}
function Registrations {
    foreach ($view in 'Registry32','Registry64') {
        $hive = [Microsoft.Win32.RegistryKey]::OpenBaseKey('CurrentUser',$view)
        try {
            $key = $hive.OpenSubKey('Software\Microsoft\Windows\CurrentVersion\Uninstall\TablePilot')
            if ($key) {
                try { [pscustomobject]@{ Version = $key.GetValue('DisplayVersion'); Path = $key.GetValue('DisplayIcon') } }
                finally { $key.Dispose() }
            }
        } finally { $hive.Dispose() }
    }
}
function App-Running { return $null -ne (Get-Process -Name TablePilot -ErrorAction SilentlyContinue) }
function Hash-Of([string]$path) { return (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash }
function Get-SignatureDetails([string]$Path) {
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    $signer = ''; $signerThumbprint = ''; $timestamp = ''; $timestampThumbprint = ''
    if ($null -ne $signature.SignerCertificate) {
        $signer = [string]$signature.SignerCertificate.Subject
        $signerThumbprint = [string]$signature.SignerCertificate.Thumbprint
    }
    if ($null -ne $signature.TimeStamperCertificate) {
        $timestamp = [string]$signature.TimeStamperCertificate.Subject
        $timestampThumbprint = [string]$signature.TimeStamperCertificate.Thumbprint
    }
    return [pscustomobject]@{
        Status = [string]$signature.Status; Signer = $signer
        SignerThumbprint = $signerThumbprint; Timestamp = $timestamp
        TimestampThumbprint = $timestampThumbprint
    }
}
function Get-WebView2Descendants([int]$RootProcessId) {
    $all = @(Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'")
    if ($all.Count -eq 0) { return @() }
    $matched = @{}
    $pending = [System.Collections.Generic.Queue[int]]::new()
    $pending.Enqueue($RootProcessId)
    while ($pending.Count -gt 0) {
        $parentId = $pending.Dequeue()
        foreach ($process in $all) {
            $childProcessId = [int]$process.ProcessId
            if (([int]$process.ParentProcessId -eq $parentId) -and !$matched.ContainsKey($childProcessId)) {
                $matched[$childProcessId] = $process
                $pending.Enqueue($childProcessId)
            }
        }
    }
    return @($matched.Values)
}
function Get-WebView2Usage([int]$RootProcessId) {
    $processes = @(Get-WebView2Descendants -RootProcessId $RootProcessId)
    $bytes = [long]0
    $handles = [int]0
    foreach ($process in $processes) {
        $bytes += [long]$process.WorkingSetSize
        $handles += [int]$process.HandleCount
    }
    return [pscustomobject]@{
        Count = $processes.Count
        WorkingSetMiB = [math]::Round($bytes / 1MB,2)
        Handles = $handles
    }
}
function Test-WindowRecovery([Diagnostics.Process]$gui) {
    Add-Type -Namespace TablePilotQA -Name Window -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool ShowWindowAsync(System.IntPtr hwnd, int cmd);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool IsIconic(System.IntPtr hwnd);
'@
    $report.windowRecovery = 'incomplete'
    for ($i = 1; $i -le 3; $i++) {
        $gui.Refresh()
        Check (!$gui.HasExited -and $gui.MainWindowHandle -ne 0) "Window handle before cycle $i"
        $hwnd = $gui.MainWindowHandle
        [void][TablePilotQA.Window]::ShowWindowAsync($hwnd,6)
        try {
            Wait-Check { !$gui.HasExited -and [TablePilotQA.Window]::IsIconic($hwnd) } "Window minimized cycle $i"
            Start-Sleep -Seconds 2
        } finally {
            $watch = [Diagnostics.Stopwatch]::StartNew()
            [void][TablePilotQA.Window]::ShowWindowAsync($hwnd,9)
        }
        Wait-Check {
            $gui.Refresh()
            !$gui.HasExited -and ![TablePilotQA.Window]::IsIconic($hwnd) -and $gui.Responding
        } "Window responsive after restore cycle $i"
        $report.windowRestoreMs += [long]$watch.ElapsedMilliseconds
        $count = (Get-WebView2Usage -RootProcessId ([int]$gui.Id)).Count
        $report.webView2ProcessesAfterRestore += $count
        Check ($count -gt 0) "WebView2 still attached after restore cycle $i"
    }
    $report.windowRecovery = 'passed'
}
function Read-Scenario([string]$key, [string]$prompt) {
    do {
        $value = Read-Host "$prompt [PASS/PARTIAL/FAIL]"
    } until ($value -cin @('PASS','PARTIAL','FAIL'))
    $report.scenarioResults[$key] = $value
}
try {
    if ($Release) {
        $report.releaseAcceptance = 'pending'
        Check ($Run -and $Interactive -and $ShortCheck) 'Release requires -Run -Interactive -ShortCheck'
        $RequireSigned = $true
    }
    if ($Run) { $report.mode = 'lifecycle' }
    Check (!$Interactive -or $Run) 'Interactive requires -Run'
    Check (!$ShortCheck -or $Run) 'ShortCheck requires -Run'
    Check (!$SoakMinutes -or $Run) 'Soak requires -Run'
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    Check (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) 'Non-elevated session'
    $os = Get-CimInstance Win32_OperatingSystem
    $report.build = $os.Version
    $report.longPaths = [bool](Get-ItemPropertyValue -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem' -Name LongPathsEnabled -ErrorAction SilentlyContinue)
    Check ($env:PROCESSOR_ARCHITECTURE -eq 'AMD64' -and $os.ProductType -eq 1 -and [int]$os.BuildNumber -ge 10240) 'Windows 10/11 x64 with 64-bit PowerShell'
    $step = 'Read kit.json'
    $kit = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'kit.json') | ConvertFrom-Json
    Check ($kit.version -match '^\d+\.\d+\.\d+$') 'Package version format'
    $report.version = $kit.version
    $setup = Join-Path $PSScriptRoot ("TablePilot-{0}-Windows-x64-Setup.exe" -f $kit.version)
    $step = 'Installer SHA256'
    Check ((Hash-Of $setup) -eq $kit.setupSHA256) $step
    $setupSignature = Get-SignatureDetails -Path $setup
    $report.setupSignature = $setupSignature.Status
    $report.setupSigner = $setupSignature.Signer
    $report.setupSignerThumbprint = $setupSignature.SignerThumbprint
    $report.setupTimestamp = $setupSignature.Timestamp
    $report.setupTimestampThumbprint = $setupSignature.TimestampThumbprint
    if ($RequireSigned) {
        Check ($report.setupSignature -eq 'Valid' -and $report.setupSigner -ne '') 'Installer signature'
        Check ($report.setupTimestamp -ne '') 'Installer timestamp certificate'
    }
    $dir = Join-Path $env:LOCALAPPDATA 'Programs\TablePilot'
    $app = Join-Path $dir 'TablePilot.exe'
    $remove = Join-Path $dir 'Uninstall.exe'
    $link = Join-Path ([Environment]::GetFolderPath('Programs')) 'TablePilot.lnk'
    $data = Join-Path $env:APPDATA 'TablePilot'
    $profiles = Join-Path $data 'profiles.sqlite'
    $sample = Join-Path $data 'orders.sqlite'
    Check (!(App-Running) -and @(Registrations).Count -eq 0) 'No running app or existing registration'
    Check (!(Test-Path -LiteralPath $dir) -and !(Test-Path -LiteralPath $data) -and !(Test-Path -LiteralPath $link)) 'Unused installation, profile and shortcut paths'
    $step = 'WebView2 runtime'
    foreach ($root in @([Environment]::GetFolderPath('ProgramFilesX86'), $env:ProgramFiles, $env:LOCALAPPDATA)) {
        if (!$root) { continue }
        $base = Join-Path $root 'Microsoft\EdgeWebView\Application'
        if ($root -and (Test-Path -LiteralPath $base)) {
            foreach ($entry in (Get-ChildItem -LiteralPath $base -Directory)) {
                if ($entry.Name -match '^\d+(\.\d+){3}$' -and (Test-Path -LiteralPath (Join-Path $entry.FullName 'msedgewebview2.exe'))) {
                    if (!$report.webView2 -or [version]$entry.Name -gt [version]$report.webView2) { $report.webView2 = $entry.Name }
                }
            }
        }
    }
    Check ($report.webView2 -ne '') 'WebView2 found in a standard runtime location'
    if ($Run) {
        $step = 'Silent install'
        $proc = Start-Process -FilePath $setup -ArgumentList '/S' -PassThru
        Check ($proc.WaitForExit(90000) -and $proc.ExitCode -eq 0) $step
        $report.cleanup = 'inspect installation manually'
        $step = 'Installed executable'
        Check ((Hash-Of $app) -eq $kit.appSHA256) 'Installed app SHA256'
        foreach ($notice in 'LICENSE','THIRD-PARTY-NOTICES.txt') {
            $bundled = Join-Path $PSScriptRoot $notice
            $installed = Join-Path $dir $notice
            Check ((Test-Path -LiteralPath $bundled) -and (Test-Path -LiteralPath $installed) -and (Hash-Of $bundled) -eq (Hash-Of $installed)) "Installed $notice SHA256"
        }
        $reg = @(Registrations)
        Check ($reg.Count -gt 0 -and $reg[0].Version -eq $kit.version -and $reg[0].Path -eq $app) 'Uninstall registration and version'
        $uninstallHash = Hash-Of $remove
        $owned = $true
        $appSignature = Get-SignatureDetails -Path $app
        $report.appSignature = $appSignature.Status
        $report.appSigner = $appSignature.Signer
        $report.appSignerThumbprint = $appSignature.SignerThumbprint
        $report.appTimestamp = $appSignature.Timestamp
        $report.appTimestampThumbprint = $appSignature.TimestampThumbprint
        if ($RequireSigned) {
            Check ($report.appSignature -eq 'Valid' -and $report.appSigner -ne '') 'Application signature'
            Check ($report.appTimestamp -ne '') 'Application timestamp certificate'
        }
        $step = 'Start menu shortcut target'
        Check ((Test-Path -LiteralPath $link) -and (New-Object -ComObject WScript.Shell).CreateShortcut($link).TargetPath -eq $app) $step
        $step = 'Start application'
        $gui = Start-Process -FilePath $app -WorkingDirectory $dir -PassThru
        try {
            Wait-Check {
                $gui.Refresh()
                if ($gui.HasExited) { throw 'Application exited during startup' }
                $gui.MainWindowHandle -ne 0 -and $gui.Responding -and (Test-Path -LiteralPath $profiles)
            } 'Responsive window and local profile catalog'
            Check (!(Test-Path -LiteralPath $sample)) 'Clean start created no demo database'
            Wait-Check {
                (Get-WebView2Usage -RootProcessId ([int]$gui.Id)).Count -gt 0
            } 'WebView2 child process'
            if ($ShortCheck) {
                $step = 'Window minimize and restore'
                Test-WindowRecovery $gui
            }
            if ($SoakMinutes) {
                $step = 'Desktop observation'
                $csv = [IO.Path]::ChangeExtension($reportPath,'csv')
                $watch = [Diagnostics.Stopwatch]::StartNew()
                do {
                    $gui.Refresh()
                    if ($gui.HasExited -or !$gui.Responding) { throw 'Process exited or stopped responding during observation' }
                    $mib = [math]::Round($gui.WorkingSet64 / 1MB,2)
                    $report.peakWorkingSetMiB = [math]::Max([double]$report.peakWorkingSetMiB,[double]$mib)
                    $report.peakHandles = [math]::Max([int]$report.peakHandles,[int]$gui.HandleCount)
                    $webUsage = Get-WebView2Usage -RootProcessId ([int]$gui.Id)
                    if ($webUsage.Count -gt 0) { $report.webView2Samples++ }
                    $report.peakWebView2Processes = [math]::Max([int]$report.peakWebView2Processes,[int]$webUsage.Count)
                    $report.peakWebView2WorkingSetMiB = [math]::Max([double]$report.peakWebView2WorkingSetMiB,[double]$webUsage.WorkingSetMiB)
                    $report.peakWebView2Handles = [math]::Max([int]$report.peakWebView2Handles,[int]$webUsage.Handles)
                    [pscustomobject]@{
                        utc=[DateTime]::UtcNow.ToString('o'); workingSetMiB=$mib
                        handles=$gui.HandleCount; cpuSeconds=$gui.TotalProcessorTime.TotalSeconds
                        webView2Processes=$webUsage.Count; webView2WorkingSetMiB=$webUsage.WorkingSetMiB
                        webView2Handles=$webUsage.Handles
                    } |
                      Export-Csv -LiteralPath $csv -Append -NoTypeInformation -Encoding UTF8
                    $report.samples++
                    Start-Sleep -Seconds 10
                } while ($watch.Elapsed.TotalMinutes -lt $SoakMinutes)
                Check ($report.samples -ge ($SoakMinutes * 5)) 'Desktop observation sample coverage'
                Check ($report.webView2Samples -eq $report.samples -and $report.peakWebView2Processes -gt 0) 'WebView2 resource sample coverage'
            }
            if ($Interactive) {
                $step = 'Manual UI acceptance'
                $report.manual = 'incomplete'
                Write-Host 'Follow README.txt steps 1-19 on disposable test data. Leave the main window open.'
                Check ((Read-Host 'Close other windows, dialogs and transactions. Type RESTART to test recovery') -ceq 'RESTART') 'Operator ready for restart'
                $gui.Refresh()
                Check (!$gui.HasExited -and $gui.CloseMainWindow() -and $gui.WaitForExit(30000) -and $gui.ExitCode -eq 0) 'Graceful exit before resume'
                Check (!(App-Running) -and (Hash-Of $app) -eq $kit.appSHA256) 'Verified app before restart'
                $gui = Start-Process -FilePath $app -WorkingDirectory $dir -PassThru
                Wait-Check {
                    $gui.Refresh()
                    if ($gui.HasExited) { throw 'Application exited on restart' }
                    $gui.MainWindowHandle -ne 0 -and $gui.Responding
                } 'Responsive window after restart'
                $step = 'Manual acceptance after restart'
                Write-Host 'Complete README.txt steps 20-23 and the three short acceptance scenarios.'
                Read-Scenario 'queryAfterRestore' 'Query delivery and a fresh query after window restore'
                Read-Scenario 'mixedQueryExportBackup' 'Both windows responsive while exporting and backing up disposable data'
                Read-Scenario 'cancelAndResume' 'Cancel, checkpoint visibility and confirmed resume'
                $answer = Read-Host 'Type PASS for all checks, PARTIAL for untested items or FAIL'
                $values = @($report.scenarioResults.Values)
                if ($values -contains 'FAIL' -or $answer -ceq 'FAIL') { $report.manual = 'failed' }
                elseif ($answer -ceq 'PASS' -and $values -notcontains 'PARTIAL') { $report.manual = 'operator confirmed' }
                elseif ($answer -cin @('PASS','PARTIAL')) { $report.manual = 'incomplete' }
                else { $report.manual = 'failed' }
            }
            $step = 'Graceful exit'
            $gui.Refresh()
            Check (!$gui.HasExited -and $gui.CloseMainWindow() -and $gui.WaitForExit(30000) -and $gui.ExitCode -eq 0) $step
        } finally {
            if (!$gui.HasExited) { Write-Warning 'Window still open. Resolve any prompts manually. No forced exit.' }
        }
    }
    if ($Interactive -and $report.manual -ne 'operator confirmed') {
        $report.failedStep = 'Manual acceptance'
        if ($report.manual -eq 'incomplete') { $report.result = 'PARTIAL' }
    } else { $report.result = 'PASS' }
} catch {
    $report.failedStep = $step
    Write-Warning $_.Exception.Message
} finally {
    if ($owned) {
        $step = 'Cleanup safety checks'
        try {
            Check (!(App-Running) -and (Hash-Of $app) -eq $kit.appSHA256 -and (Hash-Of $remove) -eq $uninstallHash) 'App stopped and installed binaries unchanged'
            $step = 'Silent uninstall'
            $proc = Start-Process -FilePath $remove -ArgumentList '/S' -PassThru
            Check ($proc.WaitForExit(60000) -and $proc.ExitCode -eq 0) $step
            Wait-Check {
                !(Test-Path -LiteralPath $app) -and !(Test-Path -LiteralPath $remove) -and !(Test-Path -LiteralPath $link) -and @(Registrations).Count -eq 0
            } 'Application, uninstaller, shortcut and registration removed'
            $report.cleanup = 'uninstalled'
            Check (Test-Path -LiteralPath $profiles) 'User profile catalog retained'
        } catch {
            $report.result = 'FAIL'
            $report.failedStep = ($report.failedStep + ' ' + $step).Trim()
            Write-Warning $_.Exception.Message
        }
    }
    if ($Release) {
        $report.releaseAcceptance = if ($report.result -eq 'PASS') { 'passed' } else { 'incomplete' }
    }
    $report | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $reportPath -Encoding UTF8
    Write-Host "$($report.mode) $($report.result) - $reportPath"
}
if ($report.result -ne 'PASS') { exit 1 }
