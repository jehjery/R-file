param(
    [Parameter(Mandatory)][string]$Makensis,
    [Parameter(Mandatory)][string]$Output,
    [string]$WebDirectory = (Join-Path $PSScriptRoot '../dist/rclone-manager/browser')
)
$ErrorActionPreference = 'Stop'
$payload = Get-Item -LiteralPath (Join-Path $PSScriptRoot '../Bo-cai/Windows-x64/RCloneTree')
$compiler = (Resolve-Path -LiteralPath $Makensis).Path
$outputFile = [IO.Path]::GetFullPath($Output)
$web = Get-Item -LiteralPath $WebDirectory
if ($web.LinkType -or !(Test-Path -LiteralPath (Join-Path $web.FullName 'index.html') -PathType Leaf)) {
    throw 'Build the browser bundle before packaging R-file.'
}
if ($payload.LinkType -or !(Test-Path -LiteralPath (Join-Path $payload.FullName 'RCloneTree.exe'))) {
    throw 'The Windows runtime is missing.'
}
& (Join-Path $PSScriptRoot 'build-phone.ps1') -AppDir (Join-Path $payload.FullName 'resources/app')
$entries = @(Get-ChildItem -LiteralPath $payload.FullName -Recurse -Force)
$webEntries = @(Get-ChildItem -LiteralPath $web.FullName -Recurse -Force)
if (($entries + $webEntries) | Where-Object LinkType) { throw 'Installer payload contains a link.' }

# List the installed files explicitly. Uninstall keeps files added outside this manifest.
$manifest = [IO.Path]::GetTempFileName()
try {
    $lines = foreach ($entry in ($entries | Sort-Object { $_.FullName.Length } -Descending)) {
        $relative = [IO.Path]::GetRelativePath($payload.FullName, $entry.FullName).Replace('$','$$')
        if ($relative -match '(^|[\\/])(web|localsend)([\\/]|$)') { continue }
        if ($entry.PSIsContainer) { 'RMDir "$INSTDIR\' + $relative + '"' }
        else { 'Delete "$INSTDIR\' + $relative + '"' }
    }
    $lines = @(
        foreach ($entry in ($webEntries | Sort-Object { $_.FullName.Length } -Descending)) {
            $relative = [IO.Path]::GetRelativePath($web.FullName, $entry.FullName).Replace('$','$$')
            $installed = '"$INSTDIR\resources\app\web\' + $relative + '"'
            if ($entry.PSIsContainer) { 'RMDir ' + $installed }
            else { 'Delete ' + $installed }
        }
        'RMDir "$INSTDIR\resources\app\web"'
        $lines
    )
    $lines | Set-Content -LiteralPath $manifest -Encoding utf8
    & $compiler /V2 "/DPayload=$($payload.FullName)" "/DWeb=$($web.FullName)" "/DOutputFile=$outputFile" "/DUninstallFiles=$manifest" (Join-Path $PSScriptRoot 'R-File.nsi')
    if ($LASTEXITCODE -ne 0) { throw 'NSIS could not build the installer.' }
} finally {
    Remove-Item -LiteralPath $manifest
}
