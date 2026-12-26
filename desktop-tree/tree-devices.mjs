import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join} from 'node:path';
const exec=promisify(execFile);
let pending;
async function readDisks(){
 const ps=join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
 const {stdout}=await exec(ps,['-NoProfile','-NonInteractive','-Command',"[Console]::OutputEncoding=[Text.Encoding]::UTF8; [pscustomobject]@{disks=@(Get-Disk | Select-Object Number,FriendlyName,Size,BusType);parts=@(Get-Partition | Select-Object DiskNumber,DriveLetter);network=@([IO.DriveInfo]::GetDrives() | Where-Object DriveType -eq Network | Select-Object -ExpandProperty Name)} | ConvertTo-Json -Depth 4 -Compress"],{windowsHide:true,timeout:20000});
 const {disks,parts,network}=JSON.parse(stdout.trim());
 const types={7:'USB',17:'NVMe',11:'SATA',12:'SD',13:'MMC',10:'SAS'};
 return [...disks.map(d=>({id:'disk-'+d.Number,bus:types[d.BusType]||String(d.BusType||'Disk'),model:d.FriendlyName,size:d.Size,letters:parts.filter(p=>p.DiskNumber===d.Number&&/^[A-Z]$/i.test(p.DriveLetter)).map(p=>p.DriveLetter+':').sort()})).filter(d=>d.letters.length),...network.map(n=>({id:n,bus:'Network',model:'',size:0,letters:[n.slice(0,2)]}))];
}
export function devices(){return pending??=readDisks().finally(()=>pending=null)}
