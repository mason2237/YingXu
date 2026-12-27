// File authority stays in Python and the trusted main process.
const {app,BrowserWindow,ipcMain,protocol,nativeTheme,screen,dialog,shell,clipboard,safeStorage}=require('electron');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');

const ROOT=app.isPackaged?path.dirname(process.execPath):path.resolve(__dirname,'../..');
const FRONTEND=app.isPackaged?path.join(ROOT,'python/_internal/frontend'):path.join(ROOT,'frontend');
const ICON=app.isPackaged?path.join(ROOT,'python/_internal/subtitle_organizer.ico'):path.join(ROOT,'assets/subtitle_organizer.ico');
const argument=key=>process.argv.find(item=>item.startsWith(`--${key}=`))?.slice(key.length+3);
const wireVersion=2;
// Keep rc.5's compatible inbox, drafts and user preferences. Both builds
// share a single-instance lock. Older release channels remain isolated.
const defaultProfile=app.isPackaged?path.join(process.env.LOCALAPPDATA||app.getPath('appData'),'YingXu','SubtitlePreview-rc5'):path.join(ROOT,'work/electron-profile-rc5');
const profile=path.resolve(argument('profile')||defaultProfile);
const diagnostics=process.argv.includes('--diagnostics');
const {folderFrames}=require('./folder-selection.cjs');
const fixtures=diagnostics?process.argv.filter(item=>item.startsWith('--test-folder=')).map(item=>path.resolve(item.slice(14))):[];
// Isolated automated checks must not steal focus or change the user's profile.
const backgroundTest=diagnostics && fixtures.length && argument('profile') &&
  process.argv.includes('--test-background') && process.argv.includes('--mute-audio');
const effectProfile=argument('effects')==='moderate'?'moderate':'full';
const defaults={theme:'system',uiLanguage:'zh-CN',glassEnabled:true,strength:'enhanced',particlesEnabled:true,
  reducedMotion:false,mistEnabled:true,lighting:'enhanced',nativeHdr:true,
  accent:'#4169ed',frost:52,glow:60,effectsMode:'auto'};
fs.mkdirSync(profile,{recursive:true});
app.setPath('userData',profile);
app.setPath('sessionData',path.join(profile,'chromium'));
protocol.registerSchemesAsPrivileged([{scheme:'yingxu',privileges:{standard:true,secure:true,supportFetchAPI:true}}]);
let win,backend,readyResolve,quitting=false,closed=false;
if(!app.requestSingleInstanceLock())app.exit(0);
app.on('second-instance',()=>{
  if(win&&!win.isDestroyed()){
    if(win.isMinimized())win.restore();
    win.show();win.focus();
  }
});
let online,serviceSession=null,startupError='';
const internalRequests=new Map();
const backendReady=new Promise(resolve=>{readyResolve=resolve;});
let preferences={...defaults};
try {preferences={...preferences,...validatePatch(JSON.parse(fs.readFileSync(path.join(profile,'appearance.json'),'utf8')))};} catch {}
if(effectProfile==='moderate'){preferences.mistEnabled=false;preferences.particlesEnabled=false;}
let displayOutput={host:'electron',nativeHdrActive:false,hdrConfigured:false,hdrValidation:'pending',osSettingsChanged:false};

function validatePatch(patch) {
  if(!patch||Array.isArray(patch)||typeof patch!=='object'||!Object.keys(patch).length||JSON.stringify(patch).length>2048)throw Error('INVALID_APPEARANCE');
  for(const [key,value] of Object.entries(patch)) {
    if(!Object.hasOwn(defaults,key))throw Error('INVALID_APPEARANCE');
    const valid=key==='accent'?typeof value==='string'&&/^#[0-9a-f]{6}$/i.test(value):
      key==='frost'||key==='glow'?Number.isInteger(value)&&value>=0&&value<=100:
      key==='effectsMode'?['auto','full','light'].includes(value):
      key==='uiLanguage'?['zh-CN','en'].includes(value):key==='theme'?['system','light','dark'].includes(value):key==='strength'?['standard','enhanced'].includes(value):key==='lighting'?['off','soft','enhanced'].includes(value):typeof value==='boolean';
    if(!valid)throw Error('INVALID_APPEARANCE');
  }
  return patch;
}
function appearanceState() {
  const systemTheme=nativeTheme.shouldUseDarkColors?'dark':'light';
  return {...preferences,systemTheme,resolvedTheme:preferences.theme==='system'?systemTheme:preferences.theme,displayOutput};
}
function send(channel,data){if(win&&!win.isDestroyed()&&!win.webContents.isDestroyed())win.webContents.send(channel,data);}
function appearanceChanged() {
  const state=appearanceState();send('yingxu:appearance',state);
  online?.appearanceChanged();
  if(win&&!win.isDestroyed())win.setBackgroundColor(state.resolvedTheme==='dark'?'#0c1422':'#f3f6fb');
}
function write(frame) {
  if(!backend||!backend.stdin.writable||closed)throw Error('BACKEND_DISCONNECTED');
  const raw=JSON.stringify({v:2,...frame});
  if(Buffer.byteLength(raw,'utf8')>8192)throw Error('MESSAGE_TOO_LARGE');
  if(backend.stdin.writableLength>262144)throw Error('BACKEND_BUSY');
  backend.stdin.write(raw+'\n');
}
function requestBackend(action,params={}) {
  if(!serviceSession||internalRequests.size>=64)return Promise.reject(Error('BACKEND_NOT_READY'));
  const requestId=randomUUID();
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{internalRequests.delete(requestId);reject(Error('状态待同步，请刷新。'));},12000);
    internalRequests.set(requestId,{resolve,reject,timer});
    try{write({type:'request',requestId,sessionId:serviceSession,action,params});}
    catch(error){clearTimeout(timer);internalRequests.delete(requestId);reject(error);}
  });
}
function trusted(event) {
  if(!win||event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame||event.senderFrame.origin!=='yingxu://app')throw Error('UNTRUSTED_FRAME');
}
function expose(name,handler){ipcMain.handle(name,(event,...args)=>{
  trusted(event);
  if(updates.locked&&['yingxu:request','yingxu:drop','yingxu:transfer','yingxu:torrent-drop'].includes(name))
    throw Error('UPDATE_IN_PROGRESS');
  return handler(...args);
});}
expose('yingxu:request',async raw=>{
  if(typeof raw!=='string'||Buffer.byteLength(raw,'utf8')>8192)throw Error('INVALID_REQUEST');
  await backendReady;
  const frame=JSON.parse(raw);if(frame.v!==2||Object.hasOwn(frame,'type'))throw Error('INVALID_REQUEST');write({...frame,type:'request'});
});
function sendFolders(frame, paths) {
  const frames = folderFrames(frame, paths);
  const size = frames.reduce((n, f) => n + Buffer.byteLength(JSON.stringify(f)) + 12, 0);
  if (!backend || backend.stdin.writableLength + size > 262144) throw Error('BACKEND_BUSY');
  frames.forEach(write);
}
expose('yingxu:drop',async paths=>{
  await backendReady;
  sendFolders({type:'folder.drop'}, Array.isArray(paths) ? paths : [paths]);
  return {accepted:true};
});
const {TransferCenter,clean}=require('./transfer-center.cjs');
const ui=(zh,en)=>preferences.uiLanguage==='en'?en:zh;
const transfers=new TransferCenter({ui,exe:path.join(ROOT,app.isPackaged?'tools':'work/tools','pan-engine.exe'),
  profile,defaultDir:path.join(app.getPath('downloads'),'映序自动字幕预览'),dialog,shell,safeStorage,parent:()=>win,
  send:type=>{
    if(type==='progress'&&(!win||win.isDestroyed()||win.isMinimized()||!win.isVisible()))return;
    send('yingxu:transfer-event',type);
  },request:requestBackend,write});
async function transferReply(run){
  try{return {ok:true,data:await run()};}catch(error){return {ok:false,message:clean(error.message)};}
}
const {SoftwareUpdates}=require('./software-updates.cjs');
const {updateLoaded}=require('./update-handoff.cjs');
const currentVersion=require('./package.json').version;
async function updateIdle(){
  try{
    if(closed||quitting||!serviceSession||online?.window&&!online.window.isDestroyed())return false;
    const active=()=>transfers.creatingId||transfers.flow.running.size||transfers.flow.held.size||
      [...transfers.tasks.values()].some(t=>['queued','running'].includes(t.status));
    if(active())return false;
    const state=await requestBackend('app.state');
    return state?.busy===false&&!active()&&!quitting;
  }catch{return false;}
}
const updates=new SoftwareUpdates({profile,root:ROOT,current:currentVersion,packaged:app.isPackaged,
  send:state=>send('yingxu:update-status',state),open:url=>shell.openExternal(url),
  idle:updateIdle,quit:()=>app.quit(),background:!diagnostics,
  testFolder:backgroundTest?fixtures[0]:null});
expose('yingxu:updates',(op,value)=>updates.action(op,value));
expose('yingxu:transfer',(op,p)=>transferReply(()=>transfers.handle(op,p)));
// Fixed file names only. A missing or damaged clip must not mute the others.
const cueNames=['navigate','select','enable','disable','open','close','scan','ready','enqueue','pause',
  'resume','import','match','preview','save','undo','confirm','review','finish','error'];
expose('yingxu:cues',async(pack='classic')=>{
  if(!['classic','wood','crystal'].includes(pack))throw Error('INVALID_SOUND_PACK');
  const folder=pack==='classic'?'':pack;
  const tracks=await Promise.allSettled(cueNames.map(async key=>{
    const bytes=await fs.promises.readFile(path.join(FRONTEND,'assets','sounds',folder,key+'.wav'));
    return [key,new Uint8Array(bytes)];
  }));
  return Object.fromEntries(tracks.filter(t=>t.status==='fulfilled').map(t=>t.value));
});
expose('yingxu:torrent-drop',file=>transferReply(()=>transfers.local(file)));
expose('yingxu:appearance:get',()=>appearanceState());
expose('yingxu:review:focus',()=>{
  if(win.isMinimized())win.restore();
  win.show();win.focus();
});
function updateAppearance(patch){
  try {
    const next={...preferences,...validatePatch(patch)};
    fs.writeFileSync(path.join(profile,'appearance.json'),JSON.stringify(next));preferences=next;appearanceChanged();
    return {ok:true,state:appearanceState()};
  } catch{return {ok:false,state:appearanceState()};}
}
expose('yingxu:appearance:update',updateAppearance);
expose('yingxu:hdr:report',report=>{
  if(!report||typeof report!=='object'||Object.keys(report).some(key=>!['configured','format','toneMapping','reason','adapter'].includes(key)))throw Error('INVALID_HDR_REPORT');
  displayOutput={...displayOutput,hdrConfigured:report.configured===true&&report.format==='rgba16float'&&report.toneMapping==='extended',
    canvasFormat:report.format,canvasToneMapping:report.toneMapping,hdrReason:String(report.reason||'').slice(0,200),adapter:String(report.adapter||'').slice(0,200)};
  appearanceChanged();return {ok:true};
});
async function native(frame) {
  const reply={type:'native.result',requestId:frame.requestId,sessionId:frame.sessionId,action:frame.action};
  try {
    if(frame.action==='sync.tool') {
      const result=await dialog.showOpenDialog(win,{title:ui('选择你信任的本机 FFmpeg（将核对并运行所选工具）','Choose a trusted local FFmpeg executable to verify and run'),filters:[{name:'FFmpeg',extensions:['exe']}],properties:['openFile']});
      reply.cancelled=result.canceled;if(!result.canceled)reply.path=result.filePaths[0];
    } else if(frame.action==='folder.choose') {
      const buttonLabel=frame.append?ui('添加文件夹','Add folders'):ui('选择文件夹','Select folders');
      // Windows can interpret Enter on highlighted rows as a request to open
      // a folder. Point to the actual confirmation button while it is visible.
      const title=process.platform==='win32'
        ? ui('按住 Ctrl 或 Shift 多选，点「'+buttonLabel+'」确认','Ctrl or Shift to select several, then click “'+buttonLabel+'”')
        : frame.append?ui('添加文件夹（可多选）','Add folders'):ui('选择视频和字幕文件夹（可多选）','Choose video and subtitle folders');
      const result=fixtures.length?{canceled:false,filePaths:fixtures}:await dialog.showOpenDialog(win,{
        title, buttonLabel,
        properties:['openDirectory','multiSelections']
      });
      reply.cancelled=result.canceled || !result.filePaths.length;
      if (!reply.cancelled && !closed) {
        try { sendFolders(reply,result.filePaths); return; }
        catch (error) { reply.error=error.message; }
      }
    } else if(frame.action==='result.export') {
      const result=await dialog.showSaveDialog(win,{title:ui('导出整理记录','Export history'),defaultPath:ui('映序整理记录.json','YingXu-history.json'),
        filters:[{name:ui('JSON 记录','JSON history'),extensions:['json']}],properties:['showOverwriteConfirmation']});
      reply.cancelled=result.canceled;if(!result.canceled)reply.path=result.filePath;
    } else if(frame.action==='file.copyName')clipboard.writeText(path.basename(frame.path));
    else if(frame.action==='file.reveal'||['operation.cache','online.cache','sync.cache'].includes(frame.action)) {
      if(fs.statSync(frame.path).isDirectory()){const error=await shell.openPath(frame.path);if(error)throw Error(error);}
      else shell.showItemInFolder(frame.path);
    } else throw Error('ACTION_UNAVAILABLE');
  } catch{reply.error='NATIVE_FAILED';}
  if(!closed)write(reply);
}

app.whenReady().then(async()=>{
  // Use the same canonical path casing for the directory and its files on Windows.
  const frontend=await fs.promises.realpath(FRONTEND);
  const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.ttf':'font/ttf','.wav':'audio/wav'};
  protocol.handle('yingxu',async request=>{
    try {
      const url=new URL(request.url),relative=decodeURIComponent(url.pathname).replace(/^\/+/,''),target=path.resolve(frontend,relative);
      if(request.method!=='GET'||url.hostname!=='app'||url.port||url.username||url.password||url.search||url.hash||!target.startsWith(frontend+path.sep))return new Response('',{status:403});
      const real=await fs.promises.realpath(target),type=mime[path.extname(real)];
      if(!real.startsWith(frontend+path.sep)||!type)return new Response('',{status:403});
      return new Response(await fs.promises.readFile(real),{headers:{'Content-Type':type,'X-Content-Type-Options':'nosniff'}});
    } catch{return new Response('',{status:404});}
  });
  const corePython=path.join(ROOT,'.venv-core/Scripts/python.exe');
  const python=app.isPackaged?path.join(ROOT,'python/YingXuBackend.exe'):(process.env.YINGXU_PYTHON||(fs.existsSync(corePython)?corePython:path.join(ROOT,'.venv-build/Scripts/python.exe')));
  const backendArguments=app.isPackaged?['--desktop-backend']:['-u','-m','yingxu.desktop.host'];
  transfers.flow.workerConfig={exe:python,cwd:ROOT,args:app.isPackaged?['--pair-subtitles']:['-u','-m','yingxu.desktop.pairing']};
  backend=spawn(python,[...backendArguments,'--profile',path.join(profile,'python')],{
    cwd:ROOT,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONUTF8:'1'}});
  if(diagnostics)process.stdout.write(JSON.stringify({type:'backend',pid:backend.pid})+'\n');
  backend.stderr.on('data',block=>process.stderr.write(block));
  backend.stdin.on('error',()=>{});
  {const {OnlineWindow}=require('./online.cjs');online=new OnlineWindow({request:requestBackend,write,appearance:appearanceState,cue:key=>send('yingxu:online-cue',key),setLanguage:uiLanguage=>updateAppearance({uiLanguage}),icon:ICON,incoming:path.join(profile,'python/subtitles/.incoming'),diagnostics});}
  createInterface({input:backend.stdout,crlfDelay:Infinity}).on('line',line=>{
    try {
      if(Buffer.byteLength(line,'utf8')>8192){if(diagnostics)process.stderr.write(JSON.stringify({diagnostic:'oversize-frame',bytes:Buffer.byteLength(line,'utf8'),joinedFrames:(line.match(/\"v\":2/g)||[]).length})+'\n');throw Error('MESSAGE_TOO_LARGE');}
      const frame=JSON.parse(line);
      if(frame.v!==2)throw Error('PROTOCOL_MISMATCH');
      if(frame.type==='ready'){readyResolve();appearanceChanged();if(diagnostics)process.stdout.write(JSON.stringify({type:'backend.ready',runtime:frame.runtime,qtImported:frame.qtImported,protocol:frame.protocol})+'\n');}
      else if(frame.type==='startup.error'){startupError=String(frame.message||'本地任务服务未能启动。').slice(0,200);closed=true;readyResolve();}
      else if(frame.type==='reply'||frame.type==='event') {
        if(frame.type==='reply') {
          if(frame.ok&&frame.data?.sessionId){serviceSession=frame.data.sessionId;online?.changed();}
          const pending=internalRequests.get(frame.requestId);
          if(pending){clearTimeout(pending.timer);internalRequests.delete(frame.requestId);frame.ok?pending.resolve(frame.data):pending.reject(Error(frame.error?.message||'请求未完成'));return;}
        }
        send(`yingxu:${frame.type}`,JSON.stringify(frame));
        if(frame.type==='event'&&['online.changed','review.invalidated','folder.changed','job.idle'].includes(frame.event))online.changed();
      }
      else if(frame.type==='native')native(frame).catch(error=>process.stderr.write(String(error)+'\n'));
      else if(frame.type==='online.show')online.show().catch(error=>process.stderr.write('Online window: '+String(error)+'\n'));
      else if(frame.type==='browser.search')online.search(frame).catch(()=>online.fail('网站未能打开，请重试或切换来源。'));
      else if(frame.type==='browser.open')online.open(frame).catch(()=>online.notice('候选页面未能打开。'));
      else if(frame.type==='browser.stop')online.stop();
      else if(frame.type==='browser.arm')online.arm(frame).catch(()=>online.downloadFailed(frame,'下载页未能打开，请重试。'));
      else if(frame.type==='browser.disarm')online.disarm();
      else if(frame.type==='browser.capture')online.capture(frame);
      else if(frame.type==='browser.accept')online.accept(frame);
      else if(frame.type==='browser.reject')online.reject(frame);
      else if(frame.type==='transfer.subtitleReady')transfers.flow.artifactReady(frame);
      else if(frame.type==='online.window'&&diagnostics)process.stdout.write(JSON.stringify(frame)+'\n');
      else if(frame.type==='display'){displayOutput={...displayOutput,...frame.status,systemHdrEnabled:frame.status.hdrEnabled===true};appearanceChanged();}
    } catch(error){process.stderr.write('Backend protocol error: '+String(error)+'\n');}
  });
  backend.on('error',error=>{readyResolve();closed=true;send('yingxu:disconnected',String(error));});
  backend.on('exit',code=>{readyResolve();closed=true;online?.close();for(const pending of internalRequests.values()){clearTimeout(pending.timer);pending.reject(Error('后台已退出'));}internalRequests.clear();if(!quitting)send('yingxu:disconnected',`Python 服务已退出 (${code})；请重新打开映序。`);});
  const state=appearanceState();
  win=new BrowserWindow({title:'映序 · 字幕工作台',width:1280,height:860,useContentSize:true,minWidth:940,minHeight:700,show:false,
    backgroundColor:state.resolvedTheme==='dark'?'#0c1422':'#f3f6fb',icon:ICON,
    webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,sandbox:true,nodeIntegration:false,webSecurity:true,
    additionalArguments:[`--yingxu-bootstrap=${encodeURIComponent(JSON.stringify({...state,prototype:false,effectProfile,businessProtocol:wireVersion}))}`]}});
  win.removeMenu();
  win.on('minimize',()=>send('yingxu:visibility',true));
  win.on('restore',()=>send('yingxu:visibility',false));
  win.on('hide',()=>send('yingxu:visibility',true));
  win.on('show',()=>send('yingxu:visibility',false));
  const session=win.webContents.session;
  session.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
  session.setPermissionCheckHandler(()=>false);
  session.webRequest.onBeforeRequest((details,callback)=>callback({cancel:!details.url.startsWith('yingxu://app/')&&!details.url.startsWith('devtools://')}));
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',(event,url)=>{if(url!=='yingxu://app/workspace.html')event.preventDefault();});
  win.webContents.on('did-start-navigation',(_event,_url,_inPlace,isMainFrame)=>{if(isMainFrame&&!closed){serviceSession=null;write({type:'reset'});}});
  win.webContents.on('console-message',event=>{if(event.level==='error')process.stderr.write('JS: '+event.message+'\n');});
  win.webContents.on('render-process-gone',(_event,details)=>process.stderr.write('Renderer stopped: '+details.reason+'\n'));
  await Promise.race([backendReady,new Promise((_,reject)=>setTimeout(()=>reject(Error('Python startup timeout')),10000))]);
  if(closed)throw Error(startupError||'Python 服务未能启动');
  let displayTimer;
  const queryDisplay=()=>{if(!closed&&!win.isDestroyed())write({type:'display.query',handle:win.getNativeWindowHandle().readBigUInt64LE().toString()});};
  const scheduleDisplay=()=>{clearTimeout(displayTimer);displayTimer=setTimeout(queryDisplay,120);};
  queryDisplay();nativeTheme.on('updated',appearanceChanged);win.on('move',scheduleDisplay);
  screen.on('display-metrics-changed',scheduleDisplay);win.on('closed',()=>{clearTimeout(displayTimer);online?.close();});
  win.once('ready-to-show',()=>{
    if(backgroundTest)win.webContents.setBackgroundThrottling(false);
    else {win.show();if(diagnostics)win.setAlwaysOnTop(true);win.focus();}
    if(diagnostics)process.stdout.write(JSON.stringify({type:'window',pid:process.pid,handle:win.getNativeWindowHandle().readBigUInt64LE().toString(),effects:effectProfile,visible:win.isVisible()})+'\n');});
  await win.loadURL('yingxu://app/workspace.html');
  updates.start();
  if(app.isPackaged&&argument('update-token')){
    await backendReady;
    // A renderer handshake and a responsive local service prove successful
    // startup. A loading HTML file on its own is not sufficient.
    for(let attempt=0;attempt<120&&!serviceSession&&!closed;attempt++)
      await new Promise(resolve=>setTimeout(resolve,100));
    if(!serviceSession||closed){app.quit();return;}
    try{await requestBackend('app.state');}catch{app.quit();return;}
    await updateLoaded({profile,root:ROOT,token:argument('update-token'),current:currentVersion}).catch(()=>{});
    setTimeout(()=>updates.report(),2000).unref();
  }
}).catch(error=>{process.stderr.write(String(error.stack||error)+'\n');dialog.showErrorBox('映序未能启动',startupError||'本地服务未能启动，请检查运行环境。文件与数据目录均已保留。');app.quit();});
app.on('window-all-closed',()=>app.quit());
app.on('before-quit',event=>{
  if(!quitting){updates.close();transfers.flow.shutdown();transfers.engine.close();}
  if(quitting||!backend||closed)return;
  event.preventDefault();quitting=true;online?.close();write({type:'shutdown'});
  // A slow media operation must finish cooperatively; never kill its Python worker.
  backend.once('exit',()=>app.quit());
});
