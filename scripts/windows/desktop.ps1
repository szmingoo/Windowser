param([Parameter(Mandatory=$true)][string]$Request)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$q = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($Request)) | ConvertFrom-Json
if ($q.op -in @('windows','inspect','capture','action','closeWindow')) {
Add-Type -AssemblyName System.Drawing,UIAutomationClient,UIAutomationTypes,WindowsBase
$refs = @('System.dll','System.Core.dll')
$refs += [Drawing.Bitmap].Assembly.Location
$refs += [Windows.Automation.AutomationElement].Assembly.Location
$refs += [Windows.Automation.ControlType].Assembly.Location
$refs += [Windows.Rect].Assembly.Location
Add-Type -Path (Join-Path $PSScriptRoot 'desktop.cs') -ReferencedAssemblies $refs
[WindowserDesktop]::EnableDpi()
}

function ExeFrom([string]$value) {
  $value = [Environment]::ExpandEnvironmentVariables($value)
  if ($value -match '^\s*"([^"]+\.exe)"' -or $value -match '^\s*(.*?\.exe)(?=\s|,|$)') { 
    if ([IO.Path]::IsPathRooted($Matches[1]) -and [IO.File]::Exists($Matches[1])) { return $Matches[1] }
  }
}
function Registration($item) {
  $location = [Environment]::ExpandEnvironmentVariables([string]$item.InstallLocation).Trim().Trim('"')
  $exe = ExeFrom $item.DisplayIcon
  if (!$exe -and $location -and [IO.Path]::IsPathRooted($location)) {
    $options = @(Get-ChildItem -LiteralPath $location -File -Filter '*.exe' -ErrorAction SilentlyContinue |
      Where-Object Name -NotMatch 'unins|uninstall|setup|update' | Select-Object -First 2)
    if ($options.Length -eq 1) { $exe = $options[0].FullName }
  }
  @{ name = [string]$item.DisplayName; path = [string]$exe; version = [string]$item.DisplayVersion
     key = $item.PSPath; location = $location }
}
function RegistryApps {
  foreach ($root in @(
    'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
    'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
  )) {
    Get-ItemProperty -Path $root -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -and $_.UninstallString } | ForEach-Object {
      Registration $_
    }
  }
}
function UninstallAudit {
  $audit = @{ registration = $null; services = $null; processes = $null }
  try {
    $null = Get-Item -LiteralPath $q.key
    $audit.registration = $true
  } catch {
    if ($_.CategoryInfo.Category -eq 'ObjectNotFound') { $audit.registration = $false }
    else { $audit.registryError = $_.Exception.Message }
  }
  try {
    $serviceRoot = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\CurrentControlSet\Services')
    if (!$serviceRoot) { throw '无法读取 Windows 服务清单。' }
    try {
      $audit.services = @(foreach ($name in $serviceRoot.GetSubKeyNames()) {
        try {
          $service = $serviceRoot.OpenSubKey($name)
          if (!$service) { continue }
          try {
            $type = [int]$service.GetValue('Type',0)
            if (($type -band 0x30) -eq 0) { continue }
            $parameters = $service.OpenSubKey('Parameters')
            try {
              @{ name = $name; image = [string]$service.GetValue('ImagePath','')
                 serviceDll = if ($parameters) { [string]$parameters.GetValue('ServiceDll','') } else { '' } }
            } finally { if ($parameters) { $parameters.Dispose() } }
          } finally { $service.Dispose() }
        } catch [System.Security.SecurityException], [System.UnauthorizedAccessException] {
          $audit.serviceError = '部分 Windows 服务的配置无法读取。'
          @{ name = $name; image = ''; serviceDll = '' }
        }
      })
    } finally { $serviceRoot.Dispose() }
  } catch { $audit.serviceError = $_.Exception.Message }
  try {
    $audit.processes = @(Get-Process | ForEach-Object {
      $executable = try { [string]$_.Path } catch { '' }
      @{ name = $_.ProcessName + '.exe'; pid = $_.Id; path = $executable }
    })
  } catch { $audit.processError = $_.Exception.Message }
  $audit
}
function Signature {
  Import-Module -Name (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1') -ErrorAction Stop
  $signature = Get-AuthenticodeSignature -LiteralPath $q.path
  @{ status = [string]$signature.Status; message = $signature.StatusMessage; signer = $signature.SignerCertificate.Subject; issuer = $signature.SignerCertificate.Issuer }
}
function MsiMetadata {
  $installer = New-Object -ComObject WindowsInstaller.Installer
  try { $database = $installer.OpenDatabase([string]$q.path, 0) }
  catch { throw '无法以只读方式打开 MSI 安装包。请检查文件格式和读取权限。' }
  if ($database.TablePersistent('Property') -ne 1) { throw '文件缺少有效的 MSI 安装属性表。' }
  $view = $database.OpenView("SELECT Property, Value FROM Property WHERE Property = 'ProductName' OR Property = 'ProductVersion' OR Property = 'Manufacturer' OR Property = 'ProductCode'")
  $properties = @{}
  try {
    [void]$view.Execute()
    while ($row = $view.Fetch()) { $properties[$row.StringData(1)] = $row.StringData(2) }
  } finally { [void]$view.Close() }
  if (!$properties.ProductCode -or !$properties.ProductName) { throw 'MSI 缺少产品代码或产品名称。' }

  $hasCustomActions = $false
  if ($database.TablePersistent('CustomAction') -eq 1) {
    $actions = $database.OpenView('SELECT `Action` FROM `CustomAction`')
    try {
      [void]$actions.Execute()
      $hasCustomActions = $null -ne $actions.Fetch()
    } finally { [void]$actions.Close() }
  }
  $summary = $database.SummaryInformation(0)
  @{ productName = [string]$properties.ProductName; productVersion = [string]$properties.ProductVersion
     manufacturer = [string]$properties.Manufacturer; productCode = [string]$properties.ProductCode
     template = [string]$summary.Property(7); hasCustomActions = $hasCustomActions }
}
function WaitProcess($process) {
  try {
    @{ pid = $process.Id; exitCode = if ($process.WaitForExit(1500)) { $process.ExitCode } else { $null } }
  } finally { $process.Dispose() }
}
function Uninstall {
  $app = Get-ItemProperty -LiteralPath $q.key
  if ([string]$app.DisplayName -cne $q.name -or [string]$app.DisplayVersion -cne $q.version -or [string]$app.UninstallString -cne $q.command) {
    throw '应用的注册信息已发生变化，请刷新后重新选择。'
  }
  $command = [Environment]::ExpandEnvironmentVariables([string]$app.UninstallString).Trim()
  if ($command -match '^(?:"(?:[^"]*\\)?msiexec(?:\.exe)?"|(?:[^\s]*\\)?msiexec(?:\.exe)?)\s' -and $command -match '\{[0-9a-f-]{36}\}') {
    $exe = Join-Path ([Environment]::SystemDirectory) 'msiexec.exe'
    $arguments = '/x ' + $Matches[0]
  } elseif ($command -match '^(?:"([^"]+\.exe)"|(.+?\.exe))(?=\s|$)\s*(.*)$') {
    $exe = if ($Matches[1]) { $Matches[1] } else { $Matches[2] }
    $arguments = $Matches[3]
    if (![IO.Path]::IsPathRooted($exe) -or ![IO.File]::Exists($exe) -or [IO.Path]::GetFileName($exe) -in @('cmd.exe','powershell.exe','pwsh.exe','wscript.exe','cscript.exe','mshta.exe','rundll32.exe')) {
      throw '该卸载项需要通过 Windows 设置手动卸载。'
    }
  } else { throw '该卸载项需要通过 Windows 设置手动卸载。' }
  $params = @{ FilePath = $exe; PassThru = $true }
  if ($arguments) { $params.ArgumentList = $arguments }
  $process = Start-Process @params -Wait
  try { @{ pid = $process.Id; exitCode = $process.ExitCode } }
  finally { $process.Dispose() }
}
try {
$result = switch ($q.op) {
  'apps' { @(RegistryApps) }
  'uninstallRegistration' {
    $item = Get-ItemProperty -LiteralPath $q.key
    if (!$item.DisplayName -or !$item.UninstallString) { throw '该应用没有可用的 Windows 卸载项。' }
    $registration = Registration $item
    $registration.command = [string]$item.UninstallString
    $registration
  }
  'uninstallAudit' { UninstallAudit }
  'windows' { @([WindowserDesktop]::Windows()) }
  'inspect' { [WindowserDesktop]::Inspect([long]$q.handle,[int]$q.pid,[string]$q.started,[bool]$q.focus) }
  'closeWindow' { [WindowserDesktop]::CloseWindow([long]$q.handle,[int]$q.pid,[string]$q.started); $true }
  'processAlive' {
    $p = Get-Process -Id $q.pid -ErrorAction SilentlyContinue
    if (!$p) { $false }
    else {
      try { $p.StartTime.ToUniversalTime().Ticks.ToString() -eq $q.started }
      catch { if ($p.HasExited) { $false } else { throw } }
    }
  }
  'version' {
    $p = Get-Process -Id $q.pid
    if ($p.StartTime.ToUniversalTime().Ticks.ToString() -ne $q.started) { throw '应用进程已退出。' }
    [string][Diagnostics.FileVersionInfo]::GetVersionInfo($p.MainModule.FileName).FileVersion
  }
  'capture' { [WindowserDesktop]::Capture([long]$q.handle,[int]$q.pid,[string]$q.started,[string]$q.file) }
  'action' { [WindowserDesktop]::Action([long]$q.handle,[int]$q.pid,[string]$q.started,[string]$q.kind,[string]$q.text,[string]$q.selector,[double]$q.x,[double]$q.y,[double]$q.toX,[double]$q.toY,[int]$q.delta); $true }
  'signature' { Signature }
  'msiMetadata' { MsiMetadata }
  'install' {
    if ([IO.Path]::GetExtension($q.path) -eq '.msi') {
      WaitProcess (Start-Process -FilePath (Join-Path ([Environment]::SystemDirectory) 'msiexec.exe') -ArgumentList ('/i "' + $q.path + '"') -PassThru)
    } else { WaitProcess (Start-Process -FilePath $q.path -WorkingDirectory ([IO.Path]::GetDirectoryName($q.path)) -PassThru) }
  }
  'uninstall' { Uninstall }
  'sample' {
    $p = Get-Process -Id $q.pid
    if ($p.StartTime.ToUniversalTime().Ticks.ToString() -ne $q.started) { throw '应用进程已退出。' }
    $p.Refresh()
    @{ time = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); cpuSeconds = $p.TotalProcessorTime.TotalSeconds
      processors = [Environment]::ProcessorCount; workingSet = $p.WorkingSet64; privateBytes = $p.PrivateMemorySize64
      handles = $p.HandleCount; threads = $p.Threads.Count; responding = $p.Responding }
  }
  'events' {
    $events = @(Get-WinEvent -FilterHashtable @{LogName='Application'; StartTime=[DateTime]::Parse($q.since); Id=1000,1001,1002,1026} -MaxEvents 180 -ErrorAction SilentlyContinue |
      Where-Object { $_.Message -and $_.Message.IndexOf($q.name, [StringComparison]::OrdinalIgnoreCase) -ge 0 } |
      Select-Object -First 20 | ForEach-Object { @{ id=$_.Id; time=$_.TimeCreated.ToString('o'); message=$_.Message } })
    $events
  }
  default { throw '未知的 Windows 操作。' }
}
if ($q.op -in @('apps','windows','inspect','events')) { ConvertTo-Json -InputObject @($result | Where-Object { $_ -ne $null }) -Depth 8 -Compress }
else { ConvertTo-Json -InputObject $result -Depth 8 -Compress }
} catch {
  [Console]::Error.WriteLine($_.Exception.GetBaseException().Message)
  exit 1
}
