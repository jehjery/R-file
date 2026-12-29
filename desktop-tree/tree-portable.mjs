import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdtemp, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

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
$parts=@($q.parts)
$count=$parts.Count
if($q.action -eq 'rename'){ $count-=2 }
elseif($q.action -in @('download','mkdir','delete')){ $count-- }
foreach($part in $parts[0..($count-1)]){
  if($count -eq 0){break}
  $node=$node.GetFolder.Items()|Where-Object {$_.IsFolder -and $_.Name -ceq $part}|Select-Object -First 1
  if(!$node){throw 'Unavailable'}
}

$folder=$node.GetFolder
function Wait-RFileItem($target,$name,$size){
  for($i=0;$i -lt 120;$i++){
    Start-Sleep -Milliseconds 150
    $found=$target.Items()|Where-Object Name -CEQ $name|Select-Object -First 1
    if($found -and ($found.IsFolder -or [long]$found.ExtendedProperty('System.Size') -eq $size)){return}
  }
  throw 'Transfer incomplete'
}
if($q.action -in @('download','delete','rename')){
  $entry=$folder.Items() | Where-Object Name -CEQ $parts[$count] | Select-Object -First 1
  if(!$entry){throw 'Missing item'}
}
if($q.action -eq 'download'){
  $target=$shell.Namespace([string]$q.local)
  if(!$target -or (Test-Path -LiteralPath (Join-Path $q.local $entry.Name))){throw 'Destination unavailable'}
  $target.CopyHere($entry, 0)
  Wait-RFileItem $target $entry.Name $entry.ExtendedProperty('System.Size')
  'true'
}elseif($q.action -eq 'upload'){
  $source=Get-Item -LiteralPath $q.local
  if($source.PSIsContainer -or ($folder.Items() | Where-Object Name -EQ $source.Name)){throw 'Destination unavailable'}
  $from=$shell.Namespace([string]$source.DirectoryName)
  $folder.CopyHere($from.ParseName($source.Name),0)
  Wait-RFileItem $folder $source.Name $source.Length
  'true'
}elseif($q.action -eq 'delete'){
  $target=$shell.Namespace([string]$q.local)
  if(!$target){throw 'Backup path unavailable'}
  $bytes=$entry.ExtendedProperty('System.Size')
  $target.MoveHere($entry, 1044)
  Wait-RFileItem $target $parts[$count] $bytes
  if($folder.Items()|Where-Object Name -CEQ $parts[$count]){throw 'Not moved'}
  'true'
}elseif($q.action -in @('rename','mkdir')){
  $name=$parts[-1]
  if($folder.Items()|Where-Object Name -EQ $name){throw 'Name exists'}
  if($q.action -eq 'mkdir'){$folder.NewFolder($name,0)}else{$entry.Name=$name}
  if(!($folder.Items()|Where-Object Name -CEQ $name)){throw 'Change failed'}
  'true'
}else{
  $items=@(foreach($item in $node.GetFolder.Items()){[pscustomobject]@{name=$item.Name;dir=$item.IsFolder;size=$item.ExtendedProperty("System.Size");time=if($item.ModifyDate -and $item.ModifyDate.Year -ge 1970){([DateTimeOffset]$item.ModifyDate).ToUnixTimeMilliseconds()}}})
  ConvertTo-Json -InputObject $items -Compress
}
`;

let pending;
export async function portable(action, id, parts, run = promisify(execFile), local) {
  if (action === 'devices' && pending) return pending;
  if (
    action !== 'devices' &&
    (!['list', 'rename', 'mkdir', 'delete', 'download', 'upload'].includes(action) ||
      (['upload', 'download', 'delete'].includes(action) && !local) ||
      (action !== 'list' &&
        (!Array.isArray(parts) ||
          parts.length < (action === 'rename' ? 3 : action === 'upload' ? 1 : 2))) ||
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
      timeout: action === 'list' || action === 'devices' ? 15000 : 600000,
      maxBuffer: 8388608,
      env: { ...process.env, RF_MTP: JSON.stringify({ action, id, parts, local }) },
    }
  ).then(({ stdout }) => JSON.parse(stdout));
  if (action !== 'devices') return result;
  pending = result.finally(() => {
    pending = undefined;
  });
  return pending;
}

async function digest(file) {
  if (!(await lstat(file)).isFile()) throw Error('Invalid document');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export function portableDocuments(win, dialog, shell, request = portable) {
  const drafts = new Map();
  return async (action, id, parts) => {
    const name = parts.at(-1);
    if (
      !Array.isArray(parts) ||
      parts.length < 2 ||
      typeof name !== 'string' ||
      !/^([^<>:"/\\|?*]+)\.(txt|md|json|csv|log|docx|xlsx|pptx|odt|ods)$/i.test(name)
    )
      throw Error('Invalid document');
    const key = JSON.stringify([id, parts]);
    if (action === 'edit') {
      const { filePaths } = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
      if (!filePaths.length) return false;
      const file = join(filePaths[0], name);
      await request('download', id, parts, undefined, filePaths[0]);
      const sum = await digest(file);
      if (await shell.openPath(file)) throw Error('Open failed');
      drafts.set(key, { file, sum });
      return true;
    }
    const draft = drafts.get(key);
    if (!draft || action !== 'save') throw Error('Invalid draft');
    const current = await digest(draft.file);
    const readBack = async () => {
      const dir = await mkdtemp(join(tmpdir(), 'rfile-verify-'));
      const copy = join(dir, name);
      try {
        await request('download', id, parts, undefined, dir);
        return await digest(copy);
      } finally {
        await unlink(copy).catch(() => {});
        await rmdir(dir).catch(() => {});
      }
    };
    if (current !== draft.sum) {
      if ((await readBack()) !== draft.sum) throw Error('Changed on device');
      const backup = await mkdtemp(join(dirname(draft.file), 'rfile-original-'));
      const original = join(backup, name);
      await request('delete', id, parts, undefined, backup);
      try {
        if ((await digest(original)) !== draft.sum) throw Error('Document changed');
        await request('upload', id, parts.slice(0, -1), undefined, draft.file);
        if ((await readBack()) !== current) throw Error('Save failed');
      } catch (err) {
        await request('upload', id, parts.slice(0, -1), undefined, original).catch(() => {});
        throw err;
      }
      await unlink(original);
      await rmdir(backup);
    }
    drafts.delete(key);
    return true;
  };
}
