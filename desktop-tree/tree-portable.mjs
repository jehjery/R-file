import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';

const script = `
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.Encoding]::UTF8
$shell=New-Object -ComObject Shell.Application
$q=$env:RF_MTP|ConvertFrom-Json
$devices=@($shell.Namespace(17).Items()|Where-Object {$_.IsFolder -and $_.Path -like '::*usb#*'})
if($q.action -eq 'devices'){
  $rows=@(foreach($device in $devices){
    $serial=$null
    if($device.Path -match '(?i)(usb#[^#]+&mi_[0-9a-f]+#[^#]+)#'){
      $instance=$Matches[1].Replace('#',[char]92)
      try{
        $parent=(Get-PnpDeviceProperty -InstanceId $instance -KeyName DEVPKEY_Device_Parent -ErrorAction Stop).Data
        $serial=[System.IO.Path]::GetFileName($parent)
      }catch{}
    }
    $volumes=@()
    try{$volumes=@($device.GetFolder.Items()|Where-Object IsFolder)}catch{}
    if(!$volumes.Count){[pscustomobject]@{id=$device.Path;serial=$serial;name=$device.Name;volume='';total=0;free=0}}
    foreach($vol in $volumes){
      [pscustomobject]@{id=$device.Path;serial=$serial;name=$device.Name;volume=$vol.Name;total=$vol.ExtendedProperty('System.Capacity');free=$vol.ExtendedProperty('System.FreeSpace')}
    }
  })
  ConvertTo-Json -InputObject $rows -Compress
  exit
}
$node=$devices|Where-Object Path -CEQ $q.id|Select-Object -First 1
if(!$node){throw 'Disconnected'}
foreach($part in $q.parts){
  $node=$node.GetFolder.Items()|Where-Object {$_.IsFolder -and $_.Name -ceq $part}|Select-Object -First 1
  if(!$node){throw 'Unavailable'}
}
if($q.action -eq 'explore'){
  $shell.Explore($node.GetFolder.Self)
  'true'
}else{
  $items=@(foreach($item in $node.GetFolder.Items()){[pscustomobject]@{name=$item.Name;dir=$item.IsFolder;size=$item.ExtendedProperty("System.Size");time=if($item.ModifyDate -and $item.ModifyDate.Year -ge 1970){([DateTimeOffset]$item.ModifyDate).ToUnixTimeMilliseconds()}}})
  ConvertTo-Json -InputObject $items -Compress
}
`;

let pending;
export async function portable(action, id, parts, run = promisify(execFile)) {
  if (action === 'devices' && pending) return pending;
  if (
    action !== 'devices' &&
    (!['list', 'explore'].includes(action) ||
      typeof id !== 'string' ||
      !id ||
      !Array.isArray(parts) ||
      parts.length > 128 ||
      parts.some(
        p => typeof p !== 'string' || !p || p === '.' || p === '..' || /[\\/\x00]/.test(p)
      ))
  )
    throw Error('Invalid device request');
  const result = run(
    join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script],
    {
      windowsHide: true,
      timeout: 15000,
      maxBuffer: 8388608,
      env: { ...process.env, RF_MTP: JSON.stringify({ action, id, parts }) },
    }
  ).then(({ stdout }) => JSON.parse(stdout));
  if (action !== 'devices') return result;
  pending = result.finally(() => {
    pending = undefined;
  });
  return pending;
}
