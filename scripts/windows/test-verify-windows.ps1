#requires -Version 5.1
[CmdletBinding()]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Assert-Equal($actual, $expected, [string]$label) {
    if ($actual -ne $expected) {
        throw "$label expected '$expected', got '$actual'"
    }
}

$source = Join-Path $PSScriptRoot 'verify-windows.ps1'
$tokens = $null
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile(
    $source, [ref]$tokens, [ref]$errors
)
if ($errors.Count -ne 0) {
    $errors | ForEach-Object { Write-Error $_.Message }
    exit 1
}

$definitions = @{}
$ast.FindAll({
    param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst]
}, $true) | ForEach-Object {
    $definitions[$_.Name] = $_.Extent.Text
}
$required = @(
    'Get-SignatureDetails',
    'Get-WebView2Descendants',
    'Get-WebView2Usage'
)
foreach ($name in $required) {
    if (!$definitions.ContainsKey($name)) {
        throw "Missing function definition $name"
    }
}
. ([scriptblock]::Create((
    $required | ForEach-Object { $definitions[$_] }
) -join "`n"))

$script:signatureFixture = $null
function Get-AuthenticodeSignature {
    param([string]$LiteralPath)
    return $script:signatureFixture
}

$script:signatureFixture = [pscustomobject]@{
    Status = 'Valid'
    SignerCertificate = [pscustomobject]@{
        Subject = 'CN=TablePilot Test Publisher'
        Thumbprint = 'SIGNER-THUMBPRINT'
    }
    TimeStamperCertificate = [pscustomobject]@{
        Subject = 'CN=TablePilot Test Timestamp'
        Thumbprint = 'STAMP-THUMBPRINT'
    }
}
$signed = Get-SignatureDetails -Path 'fixture.exe'
Assert-Equal $signed.Status 'Valid' 'signature status'
Assert-Equal $signed.Signer 'CN=TablePilot Test Publisher' 'signer subject'
Assert-Equal $signed.SignerThumbprint 'SIGNER-THUMBPRINT' 'signer thumbprint'
Assert-Equal $signed.Timestamp 'CN=TablePilot Test Timestamp' 'timestamp subject'
Assert-Equal $signed.TimestampThumbprint 'STAMP-THUMBPRINT' 'timestamp thumbprint'

$script:signatureFixture = [pscustomobject]@{
    Status = 'NotSigned'
    SignerCertificate = $null
    TimeStamperCertificate = $null
}
$unsigned = Get-SignatureDetails -Path 'fixture.exe'
Assert-Equal $unsigned.Status 'NotSigned' 'unsigned status'
Assert-Equal $unsigned.Signer '' 'unsigned signer'
Assert-Equal $unsigned.SignerThumbprint '' 'unsigned signer thumbprint'
Assert-Equal $unsigned.Timestamp '' 'unsigned timestamp'
Assert-Equal $unsigned.TimestampThumbprint '' 'unsigned timestamp thumbprint'

$script:processFixture = @(
    [pscustomobject]@{
        Name = 'msedgewebview2.exe'; ProcessId = 110; ParentProcessId = 100
        WorkingSetSize = 1MB; HandleCount = 3
    },
    [pscustomobject]@{
        Name = 'msedgewebview2.exe'; ProcessId = 111; ParentProcessId = 110
        WorkingSetSize = 2MB; HandleCount = 5
    },
    [pscustomobject]@{
        Name = 'msedgewebview2.exe'; ProcessId = 112; ParentProcessId = 111
        WorkingSetSize = 3MB; HandleCount = 7
    },
    [pscustomobject]@{
        Name = 'msedgewebview2.exe'; ProcessId = 120; ParentProcessId = 100
        WorkingSetSize = 4MB; HandleCount = 11
    },
    [pscustomobject]@{
        Name = 'msedgewebview2.exe'; ProcessId = 210; ParentProcessId = 200
        WorkingSetSize = 64MB; HandleCount = 100
    }
)
function Get-CimInstance {
    param([string]$ClassName, [string]$Filter)
    Assert-Equal $ClassName 'Win32_Process' 'process class'
    Assert-Equal $Filter "Name='msedgewebview2.exe'" 'process filter'
    return $script:processFixture
}

$descendants = @(Get-WebView2Descendants -RootProcessId 100)
$ids = @($descendants | ForEach-Object { [int]$_.ProcessId } | Sort-Object)
Assert-Equal ($ids -join ',') '110,111,112,120' 'recursive WebView2 descendants'

$usage = Get-WebView2Usage -RootProcessId 100
Assert-Equal ([int]$usage.Count) 4 'WebView2 process count'
Assert-Equal ([double]$usage.WorkingSetMiB) 10 'WebView2 working set MiB'
Assert-Equal ([int]$usage.Handles) 26 'WebView2 handle count'

$empty = @(Get-WebView2Descendants -RootProcessId 999)
Assert-Equal $empty.Count 0 'missing WebView2 process tree'
$emptyUsage = Get-WebView2Usage -RootProcessId 999
Assert-Equal ([int]$emptyUsage.Count) 0 'empty WebView2 count'
Assert-Equal ([double]$emptyUsage.WorkingSetMiB) 0 'empty WebView2 working set'
Assert-Equal ([int]$emptyUsage.Handles) 0 'empty WebView2 handles'

Write-Host 'Windows validation script parser and helper fixtures passed.'
