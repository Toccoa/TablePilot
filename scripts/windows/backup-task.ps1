param([Parameter(Mandatory=$true)][ValidateSet("Install","Status","Remove")][string]$Operation)
$ErrorActionPreference="Stop"
if ($env:OS -ne 'Windows_NT'){throw 'Windows required'}
$name='TablePilot-Backup-'+[System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$exe=Join-Path $env:LOCALAPPDATA 'Programs\TablePilot\TablePilot.exe'
switch ($Operation) {
  'Status' { Get-ScheduledTaskInfo -TaskName $name }
  'Install' {
    if (!(Test-Path -LiteralPath $exe -PathType Leaf)){throw 'Install TablePilot first'}
    $action=New-ScheduledTaskAction -Execute $exe -Argument '--backup-tick'
    $trigger=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
    $identity=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    $principal=New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
    $settings=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 40)
    Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings
  }
  'Remove' {
    $task=Get-ScheduledTask -TaskName $name
    if ($task.Actions.Count -ne 1 -or $task.Actions[0].Execute -ne $exe -or $task.Actions[0].Arguments -ne '--backup-tick'){throw 'Unexpected task configuration'}
    Unregister-ScheduledTask -TaskName $name -Confirm
  }
}
