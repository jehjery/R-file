import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {createInterface} from 'node:readline';
const dir=import.meta.dirname, origin='http://127.0.0.1:19763';
let client,child,pending,timer;
function send(data){if(client)client.write('data: '+JSON.stringify(data)+'\n\n')}
function finish(path){
 if(!pending)return;
 const id=pending.id;pending=null;clearTimeout(timer);
 child.stdin.write(path?'select '+id+' '+Buffer.from(path).toString('base64')+'\n':'back '+id+'\n');
 send({cancel:id});
}
function show(){
 if(!pending||!client)return;
 send(pending);child.stdin.write('show '+pending.id+'\n');
}
const server=createServer(async(req,res)=>{
 if(req.headers.host!=='127.0.0.1:19765'||req.headers.origin!==origin)return res.writeHead(403).end();
 res.setHeader('Access-Control-Allow-Origin',origin);
 res.setHeader('Cache-Control','no-store');
 if(req.method==='OPTIONS')return res.writeHead(204,{'Access-Control-Allow-Headers':'Content-Type','Access-Control-Allow-Methods':'POST,GET'}).end();
 if(req.method==='GET'&&req.url==='/listen'){
  client?.end();client=res;res.writeHead(200,{'Content-Type':'text/event-stream'});res.write(': connected\n\n');
  res.on('close',()=>{if(client===res)client=null});show();return;
 }
 if(req.method==='POST'&&req.url==='/choice'&&req.headers['content-type']==='application/json'){
  try{let body='';req.setEncoding('utf8');for await(const s of req){body+=s;if(body.length>32768)throw Error()}
  const {id,path}=JSON.parse(body);
  if(!pending||pending.id!==id||typeof path!=='string'||(path&&!/^[a-z]:[\\/]/i.test(path)))throw Error();
  finish(path.replaceAll('/','\\'));return res.writeHead(204).end();
  }catch{return res.writeHead(400).end()}
 }
 res.writeHead(404).end();
});
server.on('error',()=>process.exit(1));
server.listen(19765,'127.0.0.1',()=>{
 child=spawn(join(dir,'TreePicker.exe'),[],{windowsHide:true,stdio:['pipe','pipe','ignore']});
 child.on('exit',()=>process.exit(0));process.on('exit',()=>child.kill());
 createInterface({input:child.stdout}).on('line',line=>{
 const [kind,id,...app]=line.split(' ');
 if(kind==='cancel'&&pending?.id===id){pending=null;clearTimeout(timer);send({cancel:id});return}
 if(kind!=='open')return;
 pending={id,app:app.join(' ')};
 timer=setTimeout(()=>finish(''),300000);
 if(client)show();
 else spawn(join(process.env.LOCALAPPDATA,'Programs','RCloneTree','RCloneTree.exe'),[],{windowsHide:true,stdio:'ignore'}).unref();
 });
});
