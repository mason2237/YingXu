'use strict';
// Trusted main-process broker. The renderer never supplies engine commands,
// file paths, cloud credentials, or complete provider entry objects.
const fs=require('node:fs');
const io=fs.promises;
const path=require('node:path');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const {randomUUID}=require('node:crypto');
const {BTTuning}=require('./bt-tuning.cjs');
const {SubtitleFlow}=require('./subtitle-flow.cjs');
const {MIB,MAX_BATCH_BYTES,downloadLimit}=require('./subtitle-limits.cjs');
const providers=new Set(['baidu','quark','pan123','mega','torrent']);
const video=new Set(['.mkv','.avi','.mp4','.ts','.mov','.m4v','.wmv','.webm','.flv']);
const subtitle=new Set(['.srt','.vtt','.ass','.ssa','.sub','.sup']);
const archive=new Set(['.zip','.7z','.rar']);
const id=()=>randomUUID().replaceAll('-','');
function kind(name){
  const ext=path.extname(name).toLowerCase();
  return video.has(ext)?'video':subtitle.has(ext)?'subtitle':archive.has(ext)?'archive':'other';
}
function clean(message){
  return String(message||'请求未完成').replace(/(?:https?:\/\/|magnet:\?)\S+/gi,'[链接]')
    .replace(/(?:cookie|token|passcode|pwd|authorization|key)\s*[:=].*/ig,'[已隐藏]').slice(0,240);
}
function assert(ok,message='操作状态已变化，请重新选择。'){if(!ok)throw Error(message);}
function brief(entry){
  return {key:entry.key,name:entry.name,folder:path.posix.dirname(entry.path||entry.name),
    kind:kind(entry.name),size:entry.size};
}
function inside(root,file){
  const rel=path.relative(root,file);
  return !path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep);
}
async function checked(root,file){
  assert(inside(root,file),'文件超出批次目录。');
  const stat=await io.lstat(file);
  const real=await io.realpath(file);
  assert(!stat.isSymbolicLink()&&inside(root,real)&&path.relative(file,real)==='','不读取链接或重定向目录。');
  return stat;
}
class Engine {
  constructor(exe,dir,notify){
    this.exe=exe;this.dir=dir;this.notify=notify;this.count=0;this.pending=new Map();
  }
  start(){
    if(this.ready)return this.ready;
    assert(fs.existsSync(this.exe),'下载组件缺失，请使用含独立引擎的完整运行包。');
    const proc=this.proc=spawn(this.exe,['-data',this.dir,'-download',path.join(this.dir,'pending')],{
      cwd:path.dirname(this.exe),stdio:['pipe','pipe','ignore'],windowsHide:true,
      env:{...process.env,YINGXU_PRIVATE_QUEUE:'1'}});
    this.ready=new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>{fail('下载引擎启动超时。');proc.kill();},20000);
      const fail=msg=>{
        clearTimeout(timeout);
        if(this.proc!==proc)return;
        this.ready=null;this.proc=null;
        const error=Error(clean(msg));reject(error);
        for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(error);}
        this.pending.clear();this.notify('exit');
      };
      proc.once('exit',()=>fail('下载引擎已关闭，请重试。'));
      proc.once('error',()=>fail('下载组件无法启动。'));
      proc.stdin.on('error',()=>fail('下载通道已关闭。'));
      createInterface({input:proc.stdout,crlfDelay:Infinity}).on('line',line=>{
        if(this.proc!==proc)return;
        try{
          const m=JSON.parse(line);
          if(m.event==='fatal'){fail(m.data);return;}
          if(m.event==='ready'){
            clearTimeout(timeout);
            if(m.data?.version!=='1.1.0-yx4'){fail('下载引擎版本不匹配。');proc.kill();return;}
            resolve();return;
          }
          if(m.event){this.notify(m.event,m.data);return;}
          const p=this.pending.get(m.id);if(!p)return;
          clearTimeout(p.timer);this.pending.delete(m.id);
          m.error?p.reject(Error(clean(m.error))):p.resolve(m.result);
        } catch { fail('下载引擎返回无效消息。');proc.kill(); }
      });
    });
    return this.ready;
  }
  async call(method,params={},cancelable=false){
    await this.start();
    if(method!=='btCatalog'&&method!=='btTuning')await this.beforeCall?.();
    assert(this.proc&&this.pending.size<32,'下载引擎繁忙，请稍后再试。');
    const key=++this.count;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{
        this.pending.delete(key);this.cancel(key);reject(Error('等待超时，请核对任务列表后重试。'));
      },cancelable||method==='addShareTasks'?245000:30000);
      this.pending.set(key,{resolve,reject,timer,cancelable});
      this.proc.stdin.write(JSON.stringify({id:key,method,params})+'\n');
    });
  }
  cancel(key){this.proc?.stdin.write(JSON.stringify({id:0,method:'cancel',params:{request:key}})+'\n');}
  stopRequests(){for(const [key,p] of this.pending)if(p.cancelable)this.cancel(key);}
  close(){if(this.proc?.stdin.writable)this.proc.stdin.end(JSON.stringify({id:0,method:'shutdown'})+'\n');}
}
class TransferCenter {
  constructor({exe,profile,defaultDir,dialog,shell,parent,send,request,write,safeStorage,ui=zh=>zh}){
    this.ui=ui;
    Object.assign(this,{profile,defaultDir,dialog,shell,parent,send,request,write});
    const dir=path.join(profile,'transfers');
    this.file=path.join(dir,'batches.json');
    this.state={batches:[],dir:defaultDir};
    if(fs.existsSync(this.file)){
      try{this.state=JSON.parse(fs.readFileSync(this.file,'utf8'));
        assert(Array.isArray(this.state.batches)&&path.isAbsolute(this.state.dir));}
      catch{this.invalid=true;}
    }
    this.engine=new Engine(exe,path.join(dir,'private'),(type,data)=>{
      if(type==='exit'){this.session=null;this.tasks.clear();this.tuning.reset();this.appliedBT=null;this.restoringBT=null;this.flow.held.clear();}
      if(type==='tasks'){
        for(const t of data.updated||[])this.tasks.set(t.id,t);
        for(const k of data.removed||[])this.tasks.delete(k);
        this.flow.reconcile();
      }
      if(type==='progress')for(const item of data.items||[]){
        const t=this.tasks.get(item.id);if(t?.status==='running')Object.assign(t,item);
      }
      if(['tasks','progress','exit','captcha'].includes(type))send(type);
    });
    this.tuning=new BTTuning(this.engine,path.join(dir,'tracker-order.json'),send);
    const saved=this.state.btPrefs;
    this.btPrefs={public:saved?.public===true,shareKiB:[32,64,128,256].includes(saved?.shareKiB)?saved.shareKiB:0};
    this.engine.beforeCall=()=>this.restoreBT();
    this.tasks=new Map();this.inputs=[];this.generation=0;this.session=null;
    this.flow=new SubtitleFlow(this,{safeStorage,checked,kind});
  }
  save(){
    assert(!this.invalid,'下载记录读取失败，原文件已保留，请检查配置。');
    fs.mkdirSync(path.dirname(this.file),{recursive:true});
    fs.writeFileSync(this.file+'.tmp',JSON.stringify(this.state),{mode:0o600});
    fs.renameSync(this.file+'.tmp',this.file);
  }
  tuningState(){
    if(!this.appliedBT&&(this.btPrefs.public||this.btPrefs.shareKiB)){
      return {...this.tuning.state,...this.btPrefs,status:'saved'};
    }
    return this.tuning.state;
  }
  async restoreBT(){
    if(this.savingBT)return this.savingBT;
    if(this.appliedBT||(!this.btPrefs.public&&!this.btPrefs.shareKiB))return;
    if(!this.restoringBT){
      const task=this.tuning.set({...this.btPrefs,confirmed:true}).then(()=>{
        this.appliedBT=true;this.send('tuning');
      }).finally(()=>{if(this.restoringBT===task)this.restoringBT=null;});
      this.restoringBT=task;
    }
    return this.restoringBT;
  }
  async saveBT(p){
    assert(!this.savingBT,'设置正在保存，请稍候。');
    const apply=async()=>{
      if(this.restoringBT)await this.restoringBT.catch(()=>{});
      const previous=this.btPrefs;
      const state=await this.tuning.set(p);
      this.state.btPrefs={public:state.public,shareKiB:state.shareKiB};
      try{this.save();}
      catch(error){
        this.state.btPrefs=previous;
        await this.tuning.set({...previous,confirmed:true});
        throw error;
      }
      this.btPrefs=this.state.btPrefs;this.appliedBT=true;
      return state;
    };
    this.savingBT=apply();
    try{return await this.savingBT;}finally{this.savingBT=null;}
  }
  async destination(){
    const base=this.state.dir;
    try{
      if(base===this.defaultDir&&!this.state.customDir)await io.mkdir(base,{recursive:true});
      const real=await io.realpath(base);
      assert((await io.stat(real)).isDirectory()&&(!this.state.customDir||path.relative(real,base)===''));
      await io.access(real,fs.constants.W_OK);
      return real;
    }catch{throw Error('保存文件夹已移动、离线或不可写。请点「保存到」重新选择文件夹。');}
  }
  async refresh(){
    const tasks=await this.engine.call('listTasks');
    this.tasks=new Map((tasks||[]).map(t=>[t.id,t]));
    this.flow.reconcile();
  }
  tasksFor(b){return [...this.tasks.values()].filter(t=>inside(b.dir,t.saveDir));}
  // Snapshot for rendering only. Match each distinct save directory to its
  // batch ancestors once. Mutating actions still check the live task map.
  groupTasks(){
    const batches=this.state.batches;
    if(batches.length<3)return null;
    const groups=new Map(),roots=new Map(),owners=new Map();
    const key=value=>process.platform==='win32'?value.toLowerCase():value;
    for(const batch of batches){
      const dir=key(path.resolve(batch.dir));
      if(!roots.has(dir))roots.set(dir,[]);
      roots.get(dir).push(batch);
      groups.set(batch,[]);
    }
    for(const task of this.tasks.values()){
      let matches=owners.get(task.saveDir);
      if(!matches){
        matches=[];
        let dir=path.resolve(task.saveDir);
        for(;;){
          const candidates=roots.get(key(dir));
          if(candidates)for(const batch of candidates){
            if(inside(batch.dir,task.saveDir))matches.push(groups.get(batch));
          }
          const parent=path.dirname(dir);
          if(parent===dir)break;
          dir=parent;
        }
        owners.set(task.saveDir,matches);
      }
      for(const list of matches)list.push(task);
    }
    return groups;
  }
  async source(text,local=false){
    assert(typeof text==='string'&&text.length>0&&text.length<16384,'请粘贴一个网盘分享或磁力链接。');
    const {shares}=await this.engine.call('detect',{text});
    this.inputs=(shares||[]).filter(l=>providers.has(l.provider)&&(l.extra?.kind==='file'?local||l.provider==='mega':true)
        &&(l.provider!=='torrent'||['file','magnet'].includes(l.extra?.kind))).slice(0,20);
    assert(this.inputs.length,'请使用百度、夸克、123 云盘、MEGA 分享，或磁力链接、本地 .torrent 文件。');
    return this.inputs.map((l,index)=>({index,provider:l.provider,name:l.providerName,
      label:l.provider==='torrent'&&l.extra?.kind==='file'?path.basename(l.url):l.id.slice(0,12),magnet:l.extra?.kind==='magnet'}));
  }
  async local(file){
    if(!file){
      const r=await this.dialog.showOpenDialog(this.parent(),{properties:['openFile'],filters:[{name:this.ui('BT 种子','BitTorrent file'),extensions:['torrent']}]});
      if(r.canceled)return null;file=r.filePaths[0];
    }
    assert(typeof file==='string'&&path.isAbsolute(file)&&!file.startsWith('\\\\')&&/\.torrent$/i.test(file),'只支持本地 .torrent 文件。');
    const st=await io.lstat(file);
    assert(st.isFile()&&st.size>0&&st.size<=32*1024*1024,'种子为空或大于 32 MiB。');
    return this.source(file,true);
  }
  async open({index,pwd='',network}){
    const link=this.inputs[index];
    assert(link&&Number.isInteger(index)&&typeof pwd==='string'&&pwd.length<=128);
    assert(link.extra?.kind!=='magnet'||network===true,'解析磁力需要联系其他节点。');
    this.cancel();
    const gen=this.generation;
    const res=await this.engine.call('openShare',{link,pwd},true);
    assert(gen===this.generation,'已取消解析。');
    if(res.needPassword)return {password:res.passwordLabel||'提取码',wrong:res.wrongPassword};
    const key=id(), sessionId=res.sessionId;
    const session=this.session={sessionId,key,title:res.title||link.providerName,provider:link.provider,entries:[],origin:{link,pwd}};
    const dirs=(res.entries||[]).filter(e=>e.isDir).map(e=>e.id);
    const tree=dirs.length?await this.engine.call('listTree',{sessionId,ids:dirs},true):{dirs:{}};
    assert(gen===this.generation,'已取消解析。');
    const files=[...(res.entries||[]),...Object.values(tree.dirs||{}).flat()].filter(e=>!e.isDir);
    session.partial=!!(tree.failed||tree.truncated);
    assert(files.length<=25000,'文件超过 25,000 个，请改用较小的分享。');
    const seen=new Set();
    for(const e of files){
      if(seen.has(e.id)||kind(e.name)==='other')continue;
      if(!e.path||e.path.split('/').some(d=>!d||d==='.'||d==='..'||/[\\:\0]/.test(d)))continue;
      seen.add(e.id);session.entries.push({...e,key:session.entries.length});
    }
    return {key,title:session.title,provider:link.provider,total:session.entries.length,note:res.downloadNote,
      partial:!!(tree.failed||tree.truncated),ignored:files.length-session.entries.length};
  }
  cancel(){
    this.generation++;this.engine.stopRequests();
    if(this.session)this.engine.call('closeShare',{sessionId:this.session.sessionId}).catch(()=>{});
    this.session=null;
  }
  async add({key,keys,confirmed,auto,subtitles}){
    const s=this.session;
    assert(s&&key===s.key&&confirmed===true&&!this.adding);
    assert(Array.isArray(keys)&&keys.length&&keys.length<=1000&&new Set(keys).size===keys.length,'每批请选择 1 至 1000 个文件。');
    const entries=keys.map(i=>{assert(Number.isInteger(i)&&s.entries[i]);return s.entries[i];});
    this.adding=true;
    try{
      const note=await this.engine.call('downloadNote',{sessionId:s.sessionId});
      assert(!note,note);
      const root=await this.destination();
      const required=entries.reduce((n,e)=>n+Math.max(0,e.size),0);
      const stat=await io.statfs(root);
      assert(stat.bavail*stat.bsize>=required,'所选磁盘空间不足，请减少选择或更换目录。');
      const token=id();
      const display=String(s.title).replace(/[<>:"/\\|?*\u0000-\u001F]/g,'_').trim().slice(0,60);
      const dir=path.join(root,(display||'映序下载')+' · '+token.slice(0,8));
      await io.mkdir(dir);
      const batch={id:token,dir,title:s.title,provider:s.provider,time:Date.now(),count:keys.length,hasSubs:entries.some(e=>kind(e.name)!=='video'),
        expected:s.provider==='torrent'?1:keys.length,auto:!!auto,hasVideo:entries.some(e=>kind(e.name)==='video')};
      const retained=this.flow.attach(batch,s,entries,subtitles);
      this.creatingId=batch.id;
      this.state.batches.unshift(batch);this.save();
      const result=await this.engine.call('addShareTasks',{sessionId:s.sessionId,entries,saveDir:dir});
      for(const t of result.added||[])this.tasks.set(t.id,t);
      batch.problem=clean(result.errors?.[0]||' ') .trim();
      this.save();
      assert(result.added?.length,batch.problem||'未能建立下载任务。');
      if(retained){this.generation++;this.session=null;}else this.cancel();
      this.inputs=[];
      return {id:token,problem:batch.problem};
    }finally{this.creatingId=null;this.adding=false;this.flow.reconcile();}
  }
  getBatch(token){
    const b=this.state.batches.find(b=>b.id===token);assert(b,'该批次已移除。');return b;
  }
  view(b,tasks=this.tasksFor(b)){
    const state=tasks.some(t=>['running','queued'].includes(t.status))?'running':
      tasks.some(t=>t.status==='paused')?'paused':
      tasks.length&&tasks.every(t=>t.status==='completed')&&tasks.length===b.expected?'completed':'failed';
    const failed=tasks.find(t=>t.status==='failed');
    const active=tasks.find(t=>t.status==='running');
    const sum=k=>tasks.reduce((n,t)=>n+Math.max(0,t[k]||0),0);
    const bt=b.provider==='torrent'&&active?{peers:active.conns||0,seeds:active.seeders||0,
      known:active.known||0,searches:active.searches||0,uploaded:active.uploaded||0,eta:active.eta??-1}:null;
    return {id:b.id,title:b.title,provider:b.provider,state,count:b.count,bt,subtitles:this.flow.info(b),
      hasVideo:b.hasVideo,hasSubs:b.hasSubs,retryable:!!failed,done:sum('downloaded'),size:sum('size'),speed:sum('speed'),
      completed:tasks.filter(t=>t.status==='completed').length,expected:b.expected,
      note:clean(failed?.error||b.problem||active?.phase||' ').trim(),auto:b.auto,imported:b.imported};
  }
  async files(b){
    const tasks=this.tasksFor(b).filter(t=>t.status==='completed');
    assert(tasks.length,'没有已完成的文件。');
    const files=[];
    const walk=async (p,depth)=>{
      assert(depth<64&&files.length<5000,'目录过大，请分批处理。');
      const stat=await checked(b.dir,p);
      if(stat.isDirectory()){
        for(const name of await io.readdir(p))if(!/\.(pandl|part|incomplete)$/i.test(name))await walk(path.join(p,name),depth+1);
      } else if(stat.isFile()&&kind(p)!=='other')files.push({p,size:stat.size});
    };
    for(const t of tasks)await walk(t.filePath,0);
    return files;
  }
  async handoff(b,p){
    const files=await this.files(b);
    if(p.mode==='scan'){
      assert(p.confirmed===true&&files.some(f=>kind(f.p)==='video'),'尚无已完成的视频。');
      const current=await this.request('app.state');
      assert(!current.busy,'请先结束当前工作台任务。');
      assert(!current.summary.folderId||p.replace===true,'请先确认切换工作台。');
      const completed=this.tasksFor(b).filter(t=>t.status==='completed');
      const root=completed.length===1&&(await io.stat(completed[0].filePath)).isDirectory()?completed[0].filePath:b.dir;
      await checked(b.dir,root);
      this.write({type:'folder.drop',path:root});b.auto=false;this.save();return {scan:true};
    }
    assert(p.mode==='subs'&&p.confirmed===true);
    const subs=files.filter(f=>kind(f.p)!=='video');
    assert(subs.length>0&&subs.length<=100,'需要 1 至 100 份已完成的字幕或压缩包。');
    for(const f of subs){
      const limit=downloadLimit(f.p);
      assert(f.size>0&&f.size<=limit,'字幕或压缩包为空，或超过该格式的 '+(limit/MIB)+' MiB 限制。');
    }
    assert(subs.reduce((v,f)=>v+f.size,0)<=MAX_BATCH_BYTES,'本批字幕超过 '+(MAX_BATCH_BYTES/MIB)+' MiB，请分批选择。');
    const token=id(), dir=path.join(this.profile,'python','subtitles','.transfers',token);
    await io.mkdir(dir,{recursive:true});
    await checked(this.profile,dir);
    try{
      for(const [i,f] of subs.entries()){
        const part=path.join(dir,String(i));await io.mkdir(part);
        await checked(b.dir,f.p);
        await io.copyFile(f.p,path.join(part,path.basename(f.p)),fs.constants.COPYFILE_EXCL);
      }
      const params={transferId:token,scanId:p.scanId,revision:p.revision,acknowledged:true};
      if(p.rowId)params.rowId=p.rowId;
      const result=await this.request('transfer.import',params);
      return {jobId:result.jobId,token};
    }catch(error){await io.rm(dir,{recursive:true,force:true});throw error;}
  }
  async cacheFolder(kind,create=true){
    const folders=new Map([['subtitles',['python','subtitles']],['speech',['python','speech-cache']],
      ['torrent',['transfers','private','torrent']],['web',['chromium','Cache']]]);
    assert(folders.has(kind),'无法识别缓存目录。');
    let dir=this.profile;
    assert((await checked(this.profile,dir)).isDirectory());
    for(const part of folders.get(kind)){
      dir=path.join(dir,part);
      if(!fs.existsSync(dir)){
        if(!create)return null;
        try{await io.mkdir(dir);}catch(error){if(error.code!=='EEXIST')throw error;}
      }
      assert((await checked(this.profile,dir)).isDirectory());
    }
    return dir;
  }
  async handle(op,p={}){
    if(op==='cacheOpen'){
      const dir=await this.cacheFolder(p.kind);
      const error=await this.shell.openPath(dir);assert(!error,error);return true;
    }
    if(op==='webInspect'||op==='webClear'){
      const browser=this.parent().webContents.session;
      await this.cacheFolder('web',false);
      const size=Math.max(0,await browser.getCacheSize());
      if(op==='webInspect'){
        this.webTicket=size?id():null;
        return {total:size,available:size,ticket:this.webTicket};
      }
      assert(this.webTicket&&this.webTicket===p.ticket&&p.acknowledged===true);
      this.webTicket=null;
      await browser.clearCache();
      return {released:Math.max(0,size-await browser.getCacheSize()),skipped:0};
    }
    assert(!this.invalid,'下载记录无法读取，已保留原文件。');
    assert(p&&typeof p==='object'&&JSON.stringify(p).length<64000);
    if(op==='torrentInspect'){
      if(!await this.cacheFolder('torrent',false))return {total:0,available:0};
      return this.engine.call('btCacheInspect');
    }
    if(op==='torrentClear'){
      assert(p.acknowledged===true&&typeof p.ticket==='string'&&/^[0-9a-f]{16}$/.test(p.ticket));
      assert(await this.cacheFolder('torrent',false));
      return this.engine.call('btCacheClear',{id:p.ticket});
    }
    if(op==='list'){
      if(p.refresh||!this.engine.proc&&this.state.batches.length)await this.refresh();
      const groups=this.groupTasks();
      this.flow.reconcile(groups);
      return {dir:this.state.dir,batches:this.state.batches.filter(b=>b.id!==this.creatingId).map(b=>this.view(b,groups?.get(b))),
        tuning:this.tuningState(),subtitlePrefs:this.flow.prefs};
    }
    if(op==='subtitlePrefs')return this.flow.preferences(p);
    if(op==='btTuning')return this.saveBT(p);
    if(op==='source')return this.source(p.text);
    if(op==='local')return this.local();
    if(op==='open')return this.open(p);
    if(op==='cancel'){this.cancel();return true;}
    if(op==='page'){
      assert(this.session&&this.session.key===p.key&&Number.isInteger(p.offset)&&p.offset>=0);
      return this.session.entries.slice(p.offset,p.offset+100).map(brief);
    }
    if(op==='directory'){
      const r=await this.dialog.showOpenDialog(this.parent(),{title:this.ui('选择默认下载文件夹','Choose download folder'),defaultPath:this.state.dir,properties:['openDirectory','createDirectory']});
      if(!r.canceled){
        const dir=await io.realpath(r.filePaths[0]);
        assert((await io.stat(dir)).isDirectory(),'请选择可用的文件夹。');
        await io.access(dir,fs.constants.W_OK);
        const last=this.state.dir,custom=this.state.customDir;
        this.state.dir=dir;this.state.customDir=true;
        try{this.save();}catch(error){this.state.dir=last;this.state.customDir=custom;throw error;}
        this.send('preferences');
      }
      return this.state.dir;
    }
    if(op==='add')return this.add(p);
    if(op==='accounts')return (await this.engine.call('accounts')).filter(a=>a.canLogin).map(({provider,loggedIn,nickname})=>({provider,loggedIn,nickname}));
    if(['startQR','pollQR','logout'].includes(op)){
      assert(['baidu','quark','pan123'].includes(p.provider));
      if(op==='logout')assert(![...this.tasks.values()].some(t=>t.provider===p.provider&&t.status!=='completed'),'请先处理该账号未完成的下载。');
      const answer=await this.engine.call(op,{provider:p.provider,qrId:p.qrId});
      return op==='pollQR'?{state:answer.state}:answer;
    }
    if(op==='captchas')return this.engine.call('pendingCaptchas');
    if(op==='captcha')return this.engine.call(p.code?'submitCaptcha':'cancelCaptcha',{id:p.id,code:p.code});
    const b=this.getBatch(p.id);
    if(op==='claimNotice'){
      const {state,subtitles:f}=this.view(b);
      const type=state==='failed'||state==='completed'&&f?.stage==='failed'?'error':
        state==='completed'&&(!f||f.stage==='matched')?'finish':state==='completed'&&f?.stage==='pending'?'review':'';
      if(!type||p.type!==type||b.notices?.[type])return false;
      b.notices={...b.notices,[type]:true};
      try{this.save();return true;}catch(error){delete b.notices[type];throw error;}
    }
    if(op==='subtitleRows')return this.flow.rows(b,p);
    if(op==='subtitleAction')return this.flow.action(b,p);
    const tasks=this.tasksFor(b);
    if(op==='reveal'){
      await checked(b.dir,b.dir);const err=await this.shell.openPath(b.dir);assert(!err,err);return true;
    }
    if(op==='files')return tasks.slice(p.offset||0,(p.offset||0)+80).map(t=>({name:t.name,state:t.status,verified:t.verified,error:t.error?clean(t.error):'',size:t.size,done:t.downloaded}));
    if(op==='handoff')return this.handoff(b,p);
    if(op==='finish'){
      assert(/^[a-f0-9]{32}$/.test(p.token));
      const dir=path.join(this.profile,'python','subtitles','.transfers',p.token);
      if(fs.existsSync(dir)){await checked(this.profile,dir);await io.rm(dir,{recursive:true,force:true});}
      if(p.ok){b.imported=true;this.save();}return true;
    }
    if(['pause','resume','remove'].includes(op)){
      const ids=tasks.filter(t=>op==='remove'||(op==='pause'?['queued','running']:['paused','failed']).includes(t.status)).map(t=>t.id);
      assert(op!=='remove'||p.confirmed===true);
      if(op==='remove')await this.flow.remove(b);
      if(ids.length)await this.engine.call(op+'Many',{ids,deleteFile:false});
      if(op==='remove'){this.state.batches=this.state.batches.filter(x=>x!==b);this.save();}
      await this.refresh();return true;
    }
    throw Error('不支持此下载操作。');
  }
}
module.exports={TransferCenter,Engine,kind,checked,clean};
