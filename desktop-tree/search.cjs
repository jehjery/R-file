const {parentPort,workerData}=require('node:worker_threads');
const fs=require('node:fs'),path=require('node:path');
const fold=s=>/^[\x00-\x7F]*$/.test(s)
 ? s.toLowerCase()
 : s.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'').replaceAll('đ','d');
const query=fold(workerData.query);
function drives(){
 if(process.platform!=='win32')return ['/'];
 const ps=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
 return require('node:child_process').execFileSync(ps,['-NoProfile','-NonInteractive','-Command','[IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -in "Fixed","Removable","Ram" -and $_.IsReady } | ForEach-Object { $_.Name }'],{windowsHide:true,timeout:10000,encoding:'utf8'}).trim().split(/\s+/).filter(x=>/^[A-Z]:\\$/i.test(x));
}
const roots=workerData.testRoots||drives();
if(!roots.length)throw Error('No disks');
const queue=roots.slice();
let rows=[],total=0,errors=0,last=Date.now();
function send(status){parentPort.postMessage({rows,status});rows=[];last=Date.now()}
const skip=new Set(['/dev','/proc','/sys','/run']);
const searching='Đang tìm · '+roots.join(' ');
for(let i=0;i<queue.length&&total<1000;i++){
 const base=queue[i];queue[i]=null;
 let entries;
 try{entries=fs.readdirSync(base,{withFileTypes:true})}catch{errors++;continue}
 for(const item of entries){
  const dir=item.isDirectory()&&!item.isSymbolicLink();
  const full=dir?path.join(base,item.name):base;
  if(dir&&!skip.has(full))queue.push(full);
  if(fold(item.name).includes(query)){
   rows.push({name:item.name,dir,folder:full});
   if(++total>=1000)break;
   if(rows.length===50)send(searching);
  }
 }
 if(Date.now()-last>350)send(searching);
}
send(total>=1000?'Đã đạt 1.000 kết quả, hãy nhập thêm ký tự':'Đã tìm xong · '+roots.join(' ')+(errors?' · Bỏ qua '+errors+' thư mục không đọc được':''));
