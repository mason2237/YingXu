'use strict';
// The desktop owns the source grant, paths and job lifecycle. The renderer can
// choose only an existing batch, video key and candidate key.
const fs=require('node:fs'),io=fs.promises,path=require('node:path');
const {spawn}=require('node:child_process');
const {createHash,randomUUID}=require('node:crypto');
const id=()=>randomUUID().replaceAll('-','');
const digest=value=>createHash('sha256').update(value).digest('hex').slice(0,32);
const textFile=name=>/\.(srt|ass|ssa|vtt)$/i.test(name);
const languages=new Set(['bilingual','zh-Hans','zh-Hant','en']);
const activeStages=new Set(['identify','search','fetch','verify','pair','retrying','canceling','undoing']);
const unresolved=new Set(['pending','failed']);
const done=new Set(['matched','kept','undone']);
const keyOf=e=>digest(JSON.stringify([e.path,e.size,e.id]));
const backoffs=[1300,3400];
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const normalize=p=>p.replaceAll('\\','/').normalize('NFC').toLowerCase();
function guard(ok,text='这项操作已经失效，请刷新。'){if(!ok)throw Error(text);}
function canRetry(error){
  if(error.permanent)return false;
  if(/授权|登录|验证码|验证失败|权限不足|受限|需要确认|失效|来源不支持|余额|没有权限|401\b|403\b|429\b/i.test(error.message))return false;
  return error.transient===true||['EBUSY','EAGAIN','EPERM','EACCES','EMFILE','ETIMEDOUT','ECONNRESET'].includes(error.code)
    ||/超时|暂时|网络中断|连接失败|连接重置|网络异常|timed out|reset by peer|\b50[0234]\b/i.test(error.message);
}
function reason(error){
  if(error.code&&typeof error.code==='string'&&/^(E[A-Z]+)$/.test(error.code))return '字幕目录暂时不可用，请检查权限和文件占用';
  return String(error.message||'字幕处理未完成').replace(/(?:https?:\/\/|magnet:\?)\S+|[A-Z]:\\\S+/ig,'[已隐藏]')
    .replace(/(?:pwd|token|cookie|authorization)\s*[:=].*/ig,'[已隐藏]').slice(0,148);
}
function issue(data){
  return Object.assign(Error(data.error||'字幕检查未完成'),{transient:data.transient===true,permanent:!data.transient});
}
function runWorker(config,input){
  guard(config?.exe,'本地字幕组件尚未就绪');
  const wire=Buffer.from(JSON.stringify(input));
  guard(wire.length<=32*1024*1024,'本批候选过多，请分批处理');
  return new Promise((resolve,reject)=>{
    const p=spawn(config.exe,config.args,{cwd:config.cwd,windowsHide:true,stdio:['pipe','pipe','ignore'],
      env:{...process.env,PYTHONUTF8:'1',PYTHONDONTWRITEBYTECODE:'1'}});
    const chunks=[];let size=0,expired=false;
    const timer=setTimeout(()=>{expired=true;p.kill()},120000);
    p.stdout.on('data',buf=>{size+=buf.length;if(size>32*1024*1024)p.kill();else chunks.push(buf)});
    p.on('error',()=>{clearTimeout(timer);reject(Error('本地字幕组件无法启动'))});
    p.stdin.on('error',()=>{});
    p.on('close',code=>{
      clearTimeout(timer);
      if(expired)return reject(Error('本地字幕处理超时'));
      if(code!==0)return reject(Error('本地字幕组件未能完成检查'));
      try{
        const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if(data.error)reject(issue(data));else resolve(data.result);
      }catch{reject(Error('字幕检查返回异常'))}
    });
    p.stdin.end(wire);
  });
}

const validVolume=value=>Number.isInteger(value)&&value>=0&&value<=100;
class SubtitleFlow{
  constructor(owner,{safeStorage,checked,kind}){
    this.owner=owner;this.safeStorage=safeStorage;this.checked=checked;this.kind=kind;
    this.root=path.join(owner.profile,'transfers','pairing');
    this.running=new Map();this.held=new Map();this.watches=new Map();this.closing=false;
    const prefs=owner.state.subtitlePrefs;
    this.prefs={enabled:prefs?.enabled!==false,language:languages.has(prefs?.language)?prefs.language:'bilingual',
      sounds:prefs?.sounds!==false,autoScan:prefs?.autoScan===true,
      soundPack:['wood','crystal'].includes(prefs?.soundPack)?prefs.soundPack:'classic',
      soundMode:prefs?.soundMode==='essential'?'essential':'full',
      soundVolume:validVolume(prefs?.soundVolume)?prefs.soundVolume:50};
    this.sequence=0;
    for(const b of owner.state.batches||[]){
      const f=b.subtitles;if(!f)continue;
      if(activeStages.has(f.stage)){
        f.stage='failed';f.note='上次字幕处理被中断，可单独继续。';
        f.interrupted=true;
      }
    }
  }
  preferences(p){
    guard(p&&typeof p==='object'&&!Array.isArray(p)&&Object.entries(p).every(([key,value])=>{
      if(key==='language')return languages.has(value);
      if(key==='soundPack')return ['classic','wood','crystal'].includes(value);
      if(key==='soundMode')return value==='full'||value==='essential';
      if(key==='soundVolume')return validVolume(value);
      return ['enabled','sounds','autoScan'].includes(key)&&typeof value==='boolean';
    }));
    const next={...this.prefs,...p};
    this.owner.state.subtitlePrefs=next;
    try{this.owner.save()}catch(e){this.owner.state.subtitlePrefs=this.prefs;throw e}
    this.prefs=next;this.owner.send('preferences');return next;
  }
  attach(batch,s,entries,options){
    if(!batch.hasVideo||options?.enabled!==true)return false;
    guard(languages.has(options.language),'请选择字幕语言。');
    const selected=new Set(entries.map(e=>e.id));
    const videos=entries.filter(e=>this.kind(e.name)==='video').map(e=>({name:e.name,size:e.size,rel:e.path,key:keyOf(e)}));
    const subs=s.entries.filter(e=>textFile(e.name)&&e.size>0&&e.size<=8*1024*1024);
    const sources=subs.slice(0,5000).map(e=>({name:e.name,key:keyOf(e),size:e.size,rel:e.path,
      folder:path.posix.dirname(e.path),kind:selected.has(e.id)?'included':'remote'}));
    const f=batch.subtitles={language:options.language,stage:'waiting',revision:0,videos,sources,rows:[],
      incomplete:s.partial||subs.length>5000,attempt:0,round:0,fetches:[]};
    if(!sources.some(e=>e.kind==='remote'))return false;
    // Credentials stay in memory or under the current OS user's encryption.
    if(this.safeStorage?.isEncryptionAvailable())try{
      f.grant=this.safeStorage.encryptString(JSON.stringify(s.origin)).toString('base64');
    }catch{}
    this.held.set(batch.id,{sessionId:s.sessionId,entries:new Map(subs.map(e=>[keyOf(e),e])),origin:s.origin});
    return true;
  }
  release(b,forget=false){
    const held=this.held.get(b.id);this.held.delete(b.id);
    if(held&&this.owner.engine.proc)this.owner.engine.call('closeShare',{sessionId:held.sessionId}).catch(()=>{});
    if(forget&&b.subtitles)delete b.subtitles.grant;
  }
  async session(b){
    const current=this.held.get(b.id);
    if(current){
      try{const note=await this.owner.engine.call('downloadNote',{sessionId:current.sessionId});guard(!note,note);return current}
      catch(error){if(!/过期|重新打开|会话|已关闭/.test(error.message))throw error;this.release(b)}
    }
    let origin=current?.origin;
    if(!origin)try{origin=JSON.parse(this.safeStorage.decryptString(Buffer.from(b.subtitles.grant,'base64')))}catch{}
    guard(origin?.link?.provider===b.provider,'分享已过期，可手选字幕或通过在线字幕查找。');
    const result=await this.owner.engine.call('openShare',origin);
    guard(!result.needPassword&&result.sessionId,'分享需要重新授权，请手动选择字幕。');
    const entries=result.entries||[],ids=entries.filter(e=>e.isDir).map(e=>e.id);
    const tree=ids.length?await this.owner.engine.call('listTree',{sessionId:result.sessionId,ids}):{};
    const all=[...entries,...Object.values(tree.dirs||{}).flat()].filter(e=>!e.isDir&&textFile(e.name));
    const handle={origin,sessionId:result.sessionId,entries:new Map(all.map(e=>[keyOf(e),e]))};
    this.held.set(b.id,handle);return handle;
  }
  info(b){
    const f=b.subtitles;if(!f)return null;
    let matched=0,pending=0,failed=0,undoable=0,first;
    for(const row of f.rows){
      if(row.state==='matched'){matched++;if(row.result?.created)undoable++;}
      else if(row.state==='pending'){pending++;first??=row;}
      else if(row.state==='failed'){failed++;first??=row;}
    }
    first??=f.rows[0];
    return {stage:f.stage,note:f.note||'',language:f.language,revision:f.revision,attempt:f.attempt,
      total:f.videos.length,matched,pending,failed,review:['pending','failed'].includes(f.stage)?pending+failed||1:0,
      undoable,
      sample:first?{identity:first.identity,version:first.version,why:first.why,subtitle:first.result?.name}:null,
      active:activeStages.has(f.stage),round:f.round};
  }
  rows(b,p){
    const f=b.subtitles;guard(f);
    const offset=Number.isSafeInteger(p.offset)&&p.offset>=0?p.offset:0;
    const shown=f.rows.filter(r=>!p.pending||unresolved.has(r.state));
    return {total:shown.length,offset,revision:f.revision,rows:shown.slice(offset,offset+12).map(r=>({
      key:r.key,name:r.name,identity:r.identity,version:r.version,state:r.state,why:r.why,existing:r.existing,
      subtitle:r.result?.name,cues:r.result?.cues,generated:!!r.result?.created,total:r.total,
      options:r.options.map(({key,name,kind,folder,why,language})=>({key,name,kind,folder,why,language}))
    }))};
  }
  notify(b,stage,note=''){
    const f=b.subtitles;f.stage=stage;f.note=note;f.revision++;
    this.owner.save();this.owner.send('subtitles');
  }
  reconcile(groups){
    if(this.closing||this.owner.adding||this.owner.invalid)return;
    for(const b of this.owner.state.batches){
      if(b.subtitles?.stage!=='waiting'||this.running.has(b.id))continue;
      if(groups===undefined)groups=this.owner.groupTasks?.()??null;
      if(this.owner.view(b,groups?.get(b)).state==='completed')this.start(b,{});
    }
  }
  check(run){
    if(run.stop||this.closing)throw Object.assign(Error('已取消字幕处理'),{cancelled:true});
  }
  async sleep(ms,run){
    for(let left=ms;left>0;left-=200){this.check(run);await delay(Math.min(left,200))}
    this.check(run);
  }
  async retry(b,run,phase,work){
    for(let attempt=0;;attempt++){
      this.check(run);
      try{
        this.notify(b,phase);
        return await work(attempt);
      }catch(e){
        this.check(run);
        if(attempt>=backoffs.length||!canRetry(e))throw e;
        b.subtitles.attempt++;
        this.notify(b,'retrying','字幕环节暂时失败，正在重试 '+(attempt+1)+' / '+backoffs.length);
        await this.sleep(backoffs[attempt],run);
      }
    }
  }
  paths(b){
    guard(/^[0-9a-f]{32}$/.test(b.id));
    const base=path.join(this.root,b.id);
    return {root:b.dir,staging:path.join(base,'files'),receipts:path.join(base,'receipts'),
      cache:path.join(this.owner.profile,'python','subtitles'),language:b.subtitles.language};
  }
  async worker(b,action,params){
    return runWorker(this.workerConfig,{...this.paths(b),action,...params});
  }
  find(files,d,base){
    const options=files.filter(f=>normalize(path.basename(f.p))===normalize(d.name)&&(!d.size||d.size===f.size));
    const exact=options.filter(f=>('/'+normalize(path.relative(base,f.p))).endsWith('/'+normalize(d.rel)));
    const found=exact.length===1?exact[0]:options.length===1?options[0]:null;
    guard(found&&found.size>0,'文件名、大小或目录不一致，已停止自动配对。');
    return {...d,name:path.basename(found.p),file:path.relative(base,found.p),size:found.size};
  }
  async inventory(b,run,p){
    const f=b.subtitles;
    const data=await this.retry(b,run,'identify',async()=>{
      const tasks=this.owner.tasksFor(b);
      guard(tasks.length===b.expected&&tasks.every(t=>t.status==='completed'&&t.size>0&&t.downloaded===t.size),
        '视频尚未完整落盘，未启动字幕下载。');
      const files=await this.owner.files(b);
      const videos=f.videos.map(v=>({...this.find(files,v,b.dir),mark:f.rows.find(r=>r.key===v.key)?.mark}));
      guard(new Set(videos.map(v=>v.file)).size===videos.length,'存在同路径视频，需核对文件。');
      const sources=f.sources.map(s=>s.kind==='included'?this.find(files,s,b.dir):s);
      return {videos,sources};
    });
    this.check(run);
    const planned=await this.retry(b,run,'search',()=>this.worker(b,'plan',data));
    const previous=new Map(f.rows.map(r=>[r.key,r]));
    f.rows=planned.map(row=>{
      const old=previous.get(row.key);
      if(p.action==='received'&&p.row!==row.key&&old)return old;
      if(row.owned)return {...row,state:'matched',result:row.owned,why:''};
      if(old?.state==='matched'&&old.result?.created){
        return {...row,state:'pending',winner:null,why:'已配字幕已修改或移走，请核对后再选择'};
      }
      if(old&&done.has(old.state))return old;
      if(p.action==='received'&&!row.winner?.startsWith('cache:'+p.artifactId+':')){
        row.winner=null;
        if(!row.why||!row.options.length)row.why='在线字幕已暂存，名称或版本还需核对';
      }
      if(f.incomplete){row.winner=null;row.why='分享清单不完整，请确认候选。'}
      return {...row,state:row.winner?'chosen':'pending'};
    });
    return new Map(data.sources.map(s=>[s.key,s]));
  }
  async taskFiles(b,job,run){
    const base=path.join(this.paths(b).staging,job.key);
    const expected=b.provider==='torrent'?1:job.refs.length;
    const tasks=()=>[...this.owner.tasks.values()].filter(t=>path.relative(base,t.saveDir)===''||
      (!path.isAbsolute(path.relative(base,t.saveDir))&&!path.relative(base,t.saveDir).startsWith('..')));
    const query=async()=>{
      await this.owner.refresh();
      return tasks();
    };
    let list=await query();
    if(!list.length){
      const session=await this.session(b);
      const entries=job.refs.map(k=>session.entries.get(k));
      guard(entries.every((e,i)=>e&&textFile(e.name)&&e.size>0&&e.size<=8*1024*1024&&keyOf(e)===job.refs[i]),
        '分享内容已变化，请手动核对字幕。');
      await io.mkdir(base,{recursive:true});
      await this.checked(this.owner.profile,base);this.check(run);
      const result=await this.owner.engine.call('addShareTasks',{sessionId:session.sessionId,entries,saveDir:base});
      for(const t of result.added||[])this.owner.tasks.set(t.id,t);
      if(!result.added?.length)throw Error(result.errors?.[0]||'字幕下载未能启动');
      list=tasks();
    }else{
      const ids=list.filter(t=>['paused','failed'].includes(t.status)).map(t=>t.id);
      if(ids.length){
        if(b.provider==='torrent'&&b.subtitles.grant&&!this.held.has(b.id))await this.session(b);
        this.check(run);await this.owner.engine.call('resumeMany',{ids});list=await query();
      }
    }
    const start=Date.now();
    for(;;){
      this.check(run);
      const failure=list.find(t=>t.status==='failed');
      if(failure)throw Error(failure.error||'字幕下载未完成');
      if(list.length===expected&&list.every(t=>t.status==='completed'))break;
      guard(list.length===expected,'部分字幕未建立下载任务，请稍后重试。');
      if(Date.now()-start>120000){
        await this.pauseSubs(b);throw Error('字幕下载超时');
      }
      await this.sleep(320,run);list=tasks();
      if(!list.length||list.some(t=>t.status==='paused'))list=await query();
    }
    const files=await this.owner.files({dir:base});
    return job.refs.map(key=>this.find(files,b.subtitles.sources.find(s=>s.key===key),this.paths(b).staging));
  }
  async fetch(b,run,jobs){
    const f=b.subtitles;
    const required=new Set(jobs.filter(j=>j.source.kind==='remote').map(j=>j.source.key));
    if(!required.size)return;
    const bytes=f.sources.filter(s=>required.has(s.key)).reduce((sum,s)=>sum+s.size,0);
    guard(required.size<=1000&&bytes<=128*1024**2,'自动字幕超过本批限制，请分批手选。');
    const groups=f.fetches.filter(item=>item.refs.some(key=>required.has(key)));
    const missing=[...required].filter(key=>!groups.some(item=>item.refs.includes(key)));
    if(missing.length){
      const job={refs:missing,key:id()};f.fetches.push(job);groups.push(job);
      this.owner.save(); // Job folder is a durable idempotency key even if Go's reply is lost.
    }
    const sources=new Map();
    for(const group of groups){
      try{
        const files=await this.retry(b,run,'fetch',()=>this.taskFiles(b,group,run));
        for(const file of files)sources.set(file.key,file);
      }catch(error){
        this.check(run);
        // A detached or unavailable share must not block a local, verified sibling.
        const keys=new Set(jobs.filter(j=>group.refs.includes(j.source.key)).map(j=>j.row.key));
        for(const row of f.rows)if(keys.has(row.key)){row.state='failed';row.why=reason(error);}
      }
    }
    for(const job of jobs)if(job.source.kind==='remote')job.source=sources.get(job.source.key);
  }
  async phase(b,run,action,jobs){
    const rows=new Map(b.subtitles.rows.map(r=>[r.key,r]));
    for(let start=0;start<jobs.length;start+=24){
      let part=jobs.slice(start,start+24);
      await this.retry(b,run,action==='commit'?'pair':action==='undo'?'undoing':'verify',async attempt=>{
        const replies=await this.worker(b,action,{jobs:part});
        const transient=[];
        for(const reply of replies){
          const r=rows.get(reply.key),job=part.find(j=>j.row.key===reply.key);
          if(reply.error){
            if(reply.transient&&action!=='undo'){
              if(attempt<backoffs.length)transient.push(job);
              else{r.state='failed';r.why=reply.error;}
              continue;
            }
            if(action==='undo')r.why=reply.error;
            else{r.state='pending';r.why=reply.error}
          }else if(action==='verify')job.proof=reply.data;
          else if(action==='commit'){r.result=reply.data;r.state='matched';r.why=''}
          else{r.state='undone';r.result=null;r.why='已撤销本次配对'}
        }
        this.owner.save();
        if(transient.length){part=transient;throw Object.assign(Error('字幕文件暂时不可用'),{transient:true})}
      });
    }
  }
  brief(row){return {key:row.key,file:row.file,name:row.name,mark:row.mark}}
  async execute(b,run,p){
    const f=b.subtitles;
    if(p.action==='undo'){
      const undo=f.rows.filter(r=>r.state==='matched'&&r.result?.created).map(r=>({row:this.brief(r)}));
      await this.phase(b,run,'undo',undo);
      const protectedCount=f.rows.filter(r=>r.state==='matched'&&r.result?.created).length;
      this.finish(b,protectedCount?protectedCount+' 份已变化或不可用，已保留。':'已撤销本次生成的字幕，视频和原字幕保留。',true);
      return;
    }
    let jobs=[];
    if(p.action==='choose'||p.action==='manual'){
      const r=f.rows.find(r=>r.key===p.row);
      let source=p.manual;
      if(!source){
        const option=r.options.find(o=>o.key===p.choice);
        guard(option);
        if(option.kind==='cache')source=option;
        else{
          const d=f.sources.find(s=>s.key===option.key);guard(d);
          source=d.kind==='included'?this.find(await this.owner.files(b),d,b.dir):d;
        }
      }
      r.state='chosen';
      jobs=[{row:this.brief(r),source,manual:true}];
    }else{
      const published=await this.inventory(b,run,p);
      for(const r of f.rows)if(r.state==='chosen'){
        const source=published.get(r.winner)||r.options.find(o=>o.key===r.winner&&o.kind==='cache');
        if(!source){r.state='pending';r.why='该候选已变化，请重新选择';continue}
        jobs.push({row:this.brief(r),source,manual:false});
      }
    }
    this.check(run);
    if(jobs.length){
      await this.fetch(b,run,jobs);
      await this.phase(b,run,'verify',jobs.filter(j=>j.source));
      this.check(run);
      const approved=jobs.filter(j=>j.proof);
      if(approved.length)await this.phase(b,run,'commit',approved);
    }
    this.check(run);this.finish(b);
  }
  finish(b,note='',undo=false){
    const f=b.subtitles;
    const stage=f.rows.some(r=>r.state==='failed')?'failed':f.rows.some(r=>r.state==='pending')?'pending':
      f.rows.some(r=>r.state==='undone')?'undone':f.rows.some(r=>r.state==='matched')?'matched':'kept';
    if(!['failed','pending'].includes(stage))this.release(b,!undo);
    if(stage==='failed'&&!note)note=f.rows.find(r=>r.state==='failed')?.why||'字幕暂未配好，可单独重试';
    this.notify(b,stage,note);
  }
  start(b,p){
    if(this.running.has(b.id)||this.closing)return false;
    const f=b.subtitles,run={stop:false};
    this.running.set(b.id,run);f.attempt=0;
    f.round++;f.interrupted=false;
    run.promise=this.execute(b,run,p).catch(e=>{
      if(this.closing)return;
      for(const r of f.rows)if(r.state==='chosen'){r.state='failed';r.why=run.stop?'已取消':reason(e)}
      if(run.stop||e.cancelled)this.notify(b,'cancelled','字幕处理已取消，已下载的视频不会改动。');
      else this.notify(b,'failed',reason(e));
    }).finally(()=>{this.running.delete(b.id);this.owner.send('subtitles')});
    return true;
  }
  async pauseSubs(b){
    const fileRoot=this.paths(b).staging+path.sep;
    const ids=[...this.owner.tasks.values()].filter(t=>t.saveDir.startsWith(fileRoot)&&['queued','running'].includes(t.status)).map(t=>t.id);
    if(ids.length)await this.owner.engine.call('pauseMany',{ids});
  }
  async online(b,row,p){
    guard(!this.opening,'请稍候，正在打开在线字幕。');
    this.opening=true;
    const valid=()=>guard(!this.closing&&this.owner.state.batches.includes(b)&&
      b.subtitles.revision===p.revision&&!this.running.has(b.id),'任务已变化，请重新选择。');
    try{
      const file=path.join(b.dir,row.file),folder=path.dirname(file);
      const stat=await this.checked(b.dir,file);
      guard(stat.isFile()&&stat.size===row.size,'视频文件已变化，无法发起搜索。');
      let current=await this.owner.request('app.state');
      guard(!current.busy&&!current.nativePending,'请先结束工作台当前任务。');
      const atTarget=()=>normalize(current.summary.displayPath||'')===normalize(folder);
      if(!atTarget()||!current.summary.scanId){
        if(current.summary.folderId&&current.summary.folderId!==p.replace)return {replace:current.summary.folderId};
        valid();this.owner.write({type:'folder.drop',path:folder});
        for(let i=0;i<300;i++){
          await delay(160);valid();current=await this.owner.request('app.state');
          if(atTarget()&&!current.busy&&current.summary.scanId)break;
          if(!atTarget()&&i>5)break;
        }
      }
      guard(atTarget()&&!current.busy&&current.summary.scanId,'尚未完成目录扫描，请稍后再试。');
      const {scanId,revision}=current.summary;
      const pathId=digest(file.replaceAll('\\','/').toLowerCase());
      let target;
      for(let offset=0;offset<5000;){
        const page=await this.owner.request('transfer.inventory',{scanId,revision,offset,limit:12});
        target=page.entries.find(e=>e.pathId===pathId&&e.name===row.name);
        offset+=page.entries.length;
        if(target||!page.entries.length||offset>=page.total)break;
      }
      guard(target,'工作台未找到同一路径的视频，请检查扫描范围。');valid();
      await this.owner.request('online.configure',{language:b.subtitles.language});
      valid();
      const opened=await this.owner.request('subtitle.open',{scanId,revision,rowId:target.rowId,external:true});
      this.watches.set(opened.taskId,{id:b.id,row:row.key});
      return {opened:true};
    }finally{this.opening=false;}
  }
  artifactReady({taskId,artifactId}){
    const watch=this.watches.get(taskId);
    if(!watch||!/^[a-f0-9]{32}$/.test(artifactId))return;
    this.watches.delete(taskId);
    const b=this.owner.state.batches.find(x=>x.id===watch.id),f=b?.subtitles;
    if(!f||!unresolved.has(f.stage)||!f.rows.some(r=>r.key===watch.row&&unresolved.has(r.state)))return;
    this.start(b,{action:'received',row:watch.row,artifactId});
  }
  async action(b,p){
    const f=b.subtitles;
    guard(f);
    const busy=this.running.get(b.id);
    if(p.action==='cancel'){
      if(busy){
        busy.stop=true;this.notify(b,'canceling','正在停止字幕处理…');
        await this.pauseSubs(b).catch(()=>{});
        await busy.promise;
        await this.pauseSubs(b).catch(()=>{});
      }else if(f.stage==='waiting')this.notify(b,'cancelled','已取消后续自动配字幕');
      return true;
    }
    guard(!busy&&p.revision===f.revision,'字幕状态已变化，请刷新。');
    guard(this.owner.view(b).state==='completed','请先完成视频下载。');
    if(p.action==='retry'){
      guard(['failed','pending','cancelled'].includes(f.stage));
      return this.start(b,{action:'retry'});
    }
    if(p.action==='undo'){
      guard(p.confirmed===true&&f.rows.some(r=>r.result?.created&&r.state==='matched'));
      return this.start(b,{action:'undo'});
    }
    const row=f.rows.find(r=>r.key===p.row);
    guard(row&&unresolved.has(row.state));
    if(p.action==='online')return this.online(b,row,p);
    if(p.action==='keep'){row.state='kept';row.why='已保留现状';this.finish(b);return true}
    if(p.action==='choose'){
      guard(row.options.some(x=>x.key===p.choice));
      return this.start(b,{action:p.action,row:p.row,choice:p.choice});
    }
    if(p.action==='manual'){
      const result=await this.owner.dialog.showOpenDialog(this.owner.parent(),{title:this.owner.ui('为 '+row.name+' 选择字幕','Choose subtitles for '+row.name),
        properties:['openFile'],filters:[{name:this.owner.ui('文本字幕','Text subtitles'),extensions:['srt','ass','ssa','vtt']}]});
      if(result.canceled)return false;
      guard(f.revision===p.revision&&this.owner.state.batches.includes(b)&&!this.running.has(b.id));
      const file=result.filePaths[0];guard(path.isAbsolute(file)&&textFile(file)&&!file.startsWith('\\\\'));
      return this.start(b,{action:'manual',row:p.row,manual:{kind:'manual',file,name:path.basename(file)}});
    }
    throw Error('此操作需要重新选择。');
  }
  async remove(b){
    if(!b.subtitles)return;
    for(const [key,watch] of this.watches)if(watch.id===b.id)this.watches.delete(key);
    await this.action(b,{action:'cancel'});
    const base=this.paths(b).staging+path.sep;
    const ids=[...this.owner.tasks.values()].filter(t=>t.saveDir.startsWith(base)).map(t=>t.id);
    if(ids.length)await this.owner.engine.call('removeMany',{ids,deleteFile:false});
    this.release(b,true);
  }
  shutdown(){
    this.closing=true;
    for(const run of this.running.values())run.stop=true;
  }
}
module.exports={SubtitleFlow,runWorker,canRetry};
