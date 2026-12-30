param([Parameter(Mandatory)][string]$AppDir)
$ErrorActionPreference = 'Stop'
$dest = Join-Path $AppDir 'vendor/phone'
$archive = Join-Path ([IO.Path]::GetTempPath()) 'scrcpy-win64-v5.2.zip'
$hash = 'f5f70ed1f7fa09577f1b6d79743623bfd52f325c5e4d3c37eec6771d8234e0fa'
if (!(Test-Path -LiteralPath $archive)) {
    Invoke-WebRequest 'https://github.com/Genymobile/scrcpy/releases/download/v5.2/scrcpy-win64-v5.2.zip' -OutFile $archive
}
if ((Get-FileHash -LiteralPath $archive).Hash -ne $hash) { throw 'Unexpected scrcpy checksum' }
$stage = Join-Path ([IO.Path]::GetTempPath()) ([IO.Path]::GetRandomFileName())
Expand-Archive -LiteralPath $archive -DestinationPath $stage
New-Item -ItemType Directory -Path $dest -Force | Out-Null
Get-ChildItem -LiteralPath (Join-Path $stage 'scrcpy-win64-v5.2') -File |
    Where-Object Extension -NotIn '.bat','.vbs' | Copy-Item -Destination $dest -Force
& "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /warnaserror /target:exe /r:System.Web.Extensions.dll "/out:$dest\PhonePane.exe" (Join-Path $PSScriptRoot 'PhonePane.cs') (Join-Path $PSScriptRoot 'PhoneStorage.cs') (Join-Path $PSScriptRoot 'PhoneBrowser.cs')
if ($LASTEXITCODE) { throw 'PhonePane compilation failed' }
& "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /warnaserror /target:exe /r:System.Web.Extensions.dll "/out:$dest\MtpReader.exe" (Join-Path $PSScriptRoot 'MtpReader.cs')
if ($LASTEXITCODE) { throw 'MtpReader compilation failed' }
