import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
export async function devices(){
 const {stdout}=await promisify(execFile)('lsblk',['--json','--bytes','--output','NAME,TYPE,MODEL,SIZE,TRAN,MOUNTPOINT']);
 function mounts(d){return [d.mountpoint,...(d.children||[]).flatMap(mounts)].filter(m=>m&&m.startsWith('/'))}
 return JSON.parse(stdout).blockdevices.filter(d=>d.type==='disk').map(d=>({id:d.name,model:d.model||d.name,bus:(d.tran||'disk').toUpperCase(),size:Number(d.size),letters:mounts(d)})).filter(d=>d.letters.length);
}
