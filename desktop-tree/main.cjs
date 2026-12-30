const {app,BrowserWindow,Notification,ipcMain,nativeImage,shell,dialog,session}=require('electron');
const path=require('node:path'),fs=require('node:fs');
const origin='http://127.0.0.1:19763';
let win;
app.setName('R-file');
if(process.platform==='linux'){
 app.commandLine.appendSwitch('js-flags','--optimize-for-size');
 process.env.MALLOC_ARENA_MAX ||= '2';
}
app.setPath('userData', path.join(app.getPath('appData'), 'RClone Manager Tree'));
if(!app.requestSingleInstanceLock()){app.quit()}else{
app.on('second-instance',()=>{if(win){win.restore();win.show();win.focus()}});
app.whenReady().then(async()=>{
 session.defaultSession.setPermissionRequestHandler((wc,perm,answer)=>answer(false));
 const runtime=await import('./runtime.mjs');
 const url=await runtime.start();
 win=new BrowserWindow({width:1190,height:810,minWidth:680,minHeight:460,autoHideMenuBar:true,icon:path.join(__dirname,'drag.png'),webPreferences:{spellcheck:false,sandbox:true,contextIsolation:true,nodeIntegration:false,preload:path.join(__dirname,'preload.cjs')}});
 const wc=win.webContents;
 wc.setWindowOpenHandler(({url})=>{if(/^(https:\/\/|mailto:)/i.test(url))shell.openExternal(url);return {action:'deny'}});
 wc.on('will-navigate',(e,url)=>{if(new URL(url).origin!==origin)e.preventDefault()});
 wc.on('will-attach-webview',e=>e.preventDefault());
 const image=nativeImage.createFromPath(path.join(__dirname,'drag.png')).resize({width:32});
 ipcMain.on('tree:drag',(e,files)=>{
 if(e.sender!==wc||e.senderFrame!==wc.mainFrame||new URL(e.senderFrame.url).origin!==origin||!Array.isArray(files)||!files.length||files.length>500)return;
 if(!files.every(f=>typeof f==='string'&&path.isAbsolute(f)&&!f.includes('\0')&&(process.platform!=='win32'||/^[a-z]:[\\/]/i.test(f))))return;
 try{wc.startDrag({file:files[0],files,icon:image})}catch(err){dialog.showErrorBox('R-file',err.message)}
 });

 const trusted=e=>e.sender===wc&&e.senderFrame===wc.mainFrame&&new URL(e.senderFrame.url).origin===origin;
 let deviceTimer;
 const devicesChanged=()=>{
   clearTimeout(deviceTimer);
   deviceTimer=setTimeout(()=>{if(!wc.isDestroyed())wc.send('tree:devices-changed')},900);
 };
 win.once('closed',()=>clearTimeout(deviceTimer));
 if (process.platform === 'linux') {
   const {createMtpDrives}=await import('./linux-mtp.mjs');
   const mtpDrives=createMtpDrives();
   ipcMain.handle('tree:mtp-drives',event=>trusted(event)?mtpDrives():[]);
   try{
     const watcher=fs.watch('/dev/bus/usb',{recursive:true},devicesChanged);
     watcher.on('error',()=>watcher.close());
     win.once('closed',()=>watcher.close());
   }catch{}
 }
 if (process.platform === 'win32' || process.platform === 'linux') {
   let wireless;
   let pasting=false;
   ipcMain.handle('tree:wire', async(event,action,value,session)=>{
     if(!trusted(event))throw Error('Unavailable');
     if(!wireless && action==='close')return;
     wireless ||= import('./tree-wireless-transfer.mjs').then(({wirelessBridge})=>wirelessBridge(win,dialog));
     return (await wireless)(action,value,session);
   });
   ipcMain.handle('tree:phone-paste',async(event,job)=>{
     if(!trusted(event)||pasting||!wireless)throw Error('Unavailable');
     if(process.platform==='linux'&&(job?.source?.phone?.id||job?.target?.phone?.id))throw Error('Unavailable');
     pasting=true;
     try{
       const {pastePhone}=await import('./tree-phone-paste.mjs');
       return await pastePhone(job,await wireless,shell);
     }finally{pasting=false}
   });
 }
 if (process.platform === 'win32') {
   const {openWindowsFile} = await import('./tree-open-file.mjs');
   const {portable,portableDocuments}=await import('./tree-portable.mjs');
   const documents=portableDocuments(win,dialog,shell);
   ipcMain.handle('tree:portable',async(event,action,id,parts)=>{
     if(!trusted(event))throw Error('Unavailable');
     if(action==='edit'||action==='save')return documents(action,id,parts);
     if(action==='delete'){
       if(!Array.isArray(parts)||parts.length<2)throw Error('Invalid path');
       const backup=await fs.promises.mkdtemp(path.join(app.getPath('temp'),'rfile-trash-'));
       await portable(action,id,parts,undefined,backup);
       await shell.trashItem(backup);
       return true;
     }
     if(action==='download'||action==='upload'){
       const {filePaths}=await dialog.showOpenDialog(win,{properties:action==='download'?['openDirectory']:['openFile','multiSelections']});
       for(const file of filePaths) await portable(action,id,parts,undefined,file);
       return !!filePaths.length;
     }
     return portable(action,id,parts);
   });
   const {phonePanel}=await import('./tree-phone.mjs');
   const panel=phonePanel(win,portable);
   ipcMain.on('tree:phone-width',(event,width)=>{if(trusted(event))panel.resize(width)});
   ipcMain.handle('tree:phone',async(event,...args)=>{
     if(!trusted(event))return false;
     const result=await panel.open(...args);
     if(result!=='send')return result;
     const choice=await dialog.showOpenDialog(win,{properties:['openFile','multiSelections']});
     if(choice.canceled)return true;
     return Promise.all(choice.filePaths.map(async file=>({
       name:path.basename(file),path:file,size:(await fs.promises.stat(file)).size,folder:false
     })));
   });
   ipcMain.on('tree:phone-close',event=>{if(trusted(event))panel.close()});
   win.on('close',panel.close);
   wc.on('did-start-loading',panel.close);
   win.hookWindowMessage(0x0219,devicesChanged);
   ipcMain.handle('tree:open-file', (event, file) =>
     trusted(event) ? openWindowsFile(file, target => shell.openPath(target)) : false);
 }
 const {createTrash}=await import('./tree-trash.mjs');
 const trash=createTrash(path.join(app.getPath('userData'),'recycle-bin'));
 ipcMain.handle('tree:trash',async(e,action,values)=>{
   if(!trusted(e))return false;
   try{return await trash(action,values)}catch{return false}
 });
 if(process.platform==='win32'||process.platform==='linux'){
   let driveCleanup;
   ipcMain.handle('tree:drive-cleanup',async(e,action,value)=>{
     if(!trusted(e)||!['scan','apply','cancel'].includes(action))return null;
     if(action==='cancel'&&!driveCleanup)return true;
     driveCleanup ||= import('./tree-drive-cleanup.mjs').then(({createDriveCleanup})=>
       createDriveCleanup(file=>shell.trashItem(file)));
     return (await driveCleanup)(action,value);
   });
   wc.on('did-start-loading',()=>{void driveCleanup?.then(cleanup=>cleanup('cancel'))});
   win.once('closed',()=>{void driveCleanup?.then(cleanup=>cleanup('cancel'))});
 }
 const {openDrive}=await import('./tree-drive.mjs');
 ipcMain.handle('tree:drive',async(e,file)=>{
   if(!trusted(e))return false;
   try{return await openDrive(file,shell,app.getPath('downloads'),async name=>{
     const {response}=await dialog.showMessageBox(win,{type:'warning',title:'R-file',message:name,detail:file.warning,buttons:[file.cancel,file.run],defaultId:0,cancelId:0});
     return response===1;
   })}catch{return false}
 });
 const {createUpdater}=await import('./tree-update.mjs');
 const update=createUpdater(app);
 ipcMain.handle('tree:update',async(event,action,version)=>{
   if(!trusted(event)|| (action==='install'&&transfer))throw Error('Unavailable');
   const result=await update(action,version);
   if(process.platform==='linux'&&action==='install'&&result===true&&!win.isDestroyed()){
     app.relaunch();
     setImmediate(()=>{if(!win.isDestroyed())win.close()});
   }
   return result;
 });
 const {localSend} = await import('./tree-localsend.mjs');
 const {createReceiver,inboxFiles} = await import('./tree-receive.mjs');
 const instance=require('node:crypto').randomBytes(16).toString('hex');
 const receive=createReceiver(app.getPath('downloads'),instance);
 ipcMain.handle('tree:inbox-files',event=>trusted(event)?inboxFiles(app.getPath('downloads')):[]);
 let incoming=false, notice, localAlias;
 ipcMain.handle('tree:receive',async(event,action,alias,pin)=>{
   if(!trusted(event))return false;
   const state=await receive(action,typeof alias==='string'&&alias.length<=64?alias:undefined,typeof pin==='string'&&pin.length<=12?pin:undefined);
   if(state.alias)localAlias=state.alias;
   if(!win.isDestroyed()){
     if(state.phase==='pending'&&!incoming&&!win.isFocused()){
       win.flashFrame(true);
       if(Notification.isSupported()){
         notice=new Notification({title:'R-file',body:state.sender,timeoutType:'default'});
         notice.once('click',()=>{
           if(!win.isDestroyed()&&incoming){win.show();win.focus()}
         });
         notice.show();
       }
     }
     if(state.phase!=='pending'&&incoming){
       win.flashFrame(false);
       notice?.close();
       notice=undefined;
     }
   }
   incoming=state.phase==='pending';
   return state;
 });
 wc.on('did-start-navigation',(_event,_url,inPlace,mainFrame)=>{
   if(mainFrame&&!inPlace)void receive('stop');
 });
 win.on('closed',()=>void receive('stop'));
 let transfer;
 ipcMain.on('tree:localsend-cancel', event => { if(trusted(event))transfer?.abort() });
 ipcMain.handle('tree:localsend', async(event, id, paths, pin, address) => {
   if(!trusted(event)||transfer)return false;
   if(!id)return localSend(undefined,undefined,undefined,undefined,undefined,address,instance);
   transfer=new AbortController();
   try{
     return await localSend(id,paths,pin,progress=>{
       if(!wc.isDestroyed())wc.send('tree:localsend-progress',progress);
     },transfer.signal,undefined,instance,localAlias);
   }finally{transfer=undefined}
 });
 const {createDeviceSync} = await import('./tree-sync.mjs');
 const home = app.getPath('home');
 const bundledSyncthing = path.join(__dirname, 'vendor', 'syncthing',
   process.platform === 'win32' ? 'syncthing.exe' : 'syncthing');
 const sync = createDeviceSync({
   state: path.join(app.getPath('userData'), 'device-sync'),
   root: path.join(home, 'R-File Sync'),
   binary: fs.existsSync(bundledSyncthing) ? bundledSyncthing : process.platform === 'win32'
     ? path.join(process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'Programs', 'Syncthing', 'syncthing.exe')
     : '/usr/bin/syncthing',
 });
 void sync.resume().catch(() => {});
 let activePanel;
 function readPanel(folder,background=false){
   if(activePanel){
     if(background||(!activePanel.background && activePanel.folder===folder))return activePanel.result;
     return activePanel.result.catch(()=>{}).then(()=>readPanel(folder));
   }
   const result=sync.panel(folder,background).finally(()=>{activePanel=undefined});
   activePanel={folder,background,result};
   return result;
 }
 const syncHistory = setInterval(() => void readPanel(undefined,true).catch(() => {}), 10000);
 syncHistory.unref();
 ipcMain.handle('tree:sync', async (event, action, code) => {
   if (!trusted(event) || !['win32', 'linux'].includes(process.platform)) return null;
   try {
     if (action === 'invite') {
       if (!Array.isArray(code)) return null;
       if (!code.length) {
         const picked = await dialog.showOpenDialog(win, {properties:['openFile','multiSelections']});
         if (picked.canceled) return '';
         code = picked.filePaths;
       }
       return await sync.invite(code, 'auto');
     }
     if (action === 'panel') return await readPanel(code);
     if (action === 'disconnect') {
       await sync.disconnect(code);
       return true;
     }
     if (action === 'status') return sync.paired();
     if (action === 'join') {
       const [invitation,...selected]=Array.isArray(code)?code:[code];
       const joined = await sync.join(invitation, async names => {
         const picked = await dialog.showOpenDialog(win, {
           title: 'R-file ⇄ ' + names.join(', ').slice(0, 180),
           defaultPath: app.getPath('downloads'),
           properties: ['openDirectory', 'createDirectory'],
         });
         return picked.canceled ? undefined : picked.filePaths[0];
       },selected);
       return joined || 'cancelled';
     }
     if (action === 'open') return await sync.openFolder(code);
   } catch (error) {
     if(action==='join'||action==='invite'){
       if(error.message==='Destination exists')return {error:'treeSync.conflict'};
       if(['Invalid selection','Unsafe selection','Different selection','Overlapping paths','Select items from one folder','Folder mismatch','Unsafe directory'].includes(error.message))return {error:'treeSync.selectionError'};
     }
     // The pairing UI shows a localized error without exposing credentials.
   }
   return null;
 });
 let scan;
 ipcMain.on('tree:search',(e,id,query)=>{
   if(e.sender!==wc||e.senderFrame!==wc.mainFrame||new URL(e.senderFrame.url).origin!==origin||!Number.isSafeInteger(id))return;
   if(query===null){if(scan?.id===id){scan.worker.terminate();scan=null}return}
   if(typeof query!=='string'||!query.trim()||query.length>512)return;
   scan?.worker.terminate();
   const worker=new (require('node:worker_threads').Worker)(path.join(__dirname,'search.cjs'),{workerData:{query}});
   scan={id,worker};
   const reply=data=>{if(scan?.worker===worker&&!wc.isDestroyed())wc.send('tree:results',id,data)};
   worker.on('message',reply);
   worker.on('error',()=>reply({rows:[],status:'Không quét được ổ đĩa'}));
   worker.on('exit',()=>{if(scan?.worker===worker)scan=null});
 });
 win.on('closed',()=>scan?.worker.terminate());
 let shuttingDown=false;
 win.on('close',e=>{if(shuttingDown)return;e.preventDefault();shuttingDown=true;win.hide();clearInterval(syncHistory);Promise.allSettled([runtime.stop(),readPanel(undefined,true).catch(()=>{}).then(()=>sync.stop())]).finally(()=>app.quit())});
 await win.loadURL(url);
}).catch(err=>{dialog.showErrorBox('R-file',err.message);app.quit()});
app.on('window-all-closed',()=>app.quit());
}
