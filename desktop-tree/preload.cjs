const {contextBridge,ipcRenderer}=require('electron');
if(location.origin==='http://127.0.0.1:19763' && window.top===window){
 let pressed=false;
 addEventListener('pointerdown',e=>{pressed=e.isTrusted&&e.button===0&&e.composedPath().some(node=>node.matches?.('[data-item-key], .grid-item, .entry-icon-wrapper'))},true);
 addEventListener('dragstart',e=>{if(e.isTrusted&&e.target.matches?.('.entry-icon-wrapper[draggable=true]'))pressed=true},true);
 for(const type of ['pointerup','pointercancel','blur'])addEventListener(type,()=>pressed=false,true);
 let seq=0;
 contextBridge.exposeInMainWorld('treeFiles',{...(['win32','linux'].includes(process.platform)?{...(process.platform==='linux'?{ubuntuDeb:true}:{}),trash:(action,values)=>action==='list'||navigator.userActivation.isActive?ipcRenderer.invoke('tree:trash',action,values):Promise.resolve(false),drive:file=>navigator.userActivation.isActive?ipcRenderer.invoke('tree:drive',file):Promise.resolve(false),update:(action,version)=>ipcRenderer.invoke('tree:update',action,version),sync:(action,code)=>ipcRenderer.invoke('tree:sync',action,code),inboxFiles:()=>ipcRenderer.invoke('tree:inbox-files'),receive:(action,alias,pin)=>ipcRenderer.invoke('tree:receive',action,alias,pin),localSend:async(id,paths,pin,progress,address)=>{
   const update=(_,value)=>progress(value);
   if(progress)ipcRenderer.on('tree:localsend-progress',update);
   try{return await ipcRenderer.invoke('tree:localsend',id,paths,pin,address)}
   finally{if(progress)ipcRenderer.removeListener('tree:localsend-progress',update)}
 },cancelLocalSend:()=>ipcRenderer.send('tree:localsend-cancel')}:{}),
 ...(process.platform==='win32'?{openFile:file=>navigator.userActivation.isActive
   ? ipcRenderer.invoke('tree:open-file',file) : Promise.resolve(false)}:{}),
 search(query,callback){
   const id=++seq;
   const receive=(_,key,data)=>{if(key===id)callback(data)};
   ipcRenderer.on('tree:results',receive);
   ipcRenderer.send('tree:search',id,query);
   return ()=>{ipcRenderer.removeListener('tree:results',receive);ipcRenderer.send('tree:search',id,null)};
 },drag(paths){
 if(!pressed||!Array.isArray(paths))return;
 pressed=false;ipcRenderer.send('tree:drag',paths);
 }});
}
