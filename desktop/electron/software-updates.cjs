'use strict';
// Portable Windows distribution. Only release metadata from the fixed upstream
// may name a candidate. No URLs, hashes, paths or commands come from the UI.
const fs=require('node:fs');
const io=fs.promises;
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {Readable,Transform}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const {prepareInstall}=require('./update-handoff.cjs');
const repo='mason2237/YingXu';
const feed='https://api.github.com/repos/'+repo+'/releases/latest';
const releases='https://github.com/'+repo+'/releases';
const assetHosts=new Set(['release-assets.githubusercontent.com','objects.githubusercontent.com','github-releases.githubusercontent.com']);
const day=24*60*60*1000,maximum=1024*1024*1024;
function fail(code){throw Object.assign(Error(code),{updateCode:code});}
function version(v) {
  if(typeof v!=='string'||!/^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(v))fail('metadata');
  return v.split('.').map(Number);
}
function compare(a,b){
  const x=version(a),y=version(b);
  return x[0]-y[0]||x[1]-y[1]||x[2]-y[2];
}
function parseRelease(data,current) {
  if(!data||data.draft!==false||data.prerelease!==false||!/^v\d+\.\d+\.\d+$/.test(data.tag_name))fail('metadata');
  const target=data.tag_name.slice(1);
  const page=releases+'/tag/v'+target;
  if(data.html_url!==page)fail('metadata');
  if(compare(target,current)<=0)return {target,page,upgrade:false};
  if(!Array.isArray(data.assets))fail('metadata');
  function asset(name,limit,optional=false){
    const rows=data.assets.filter(item=>item?.name===name);
    if(!rows.length&&optional)return null;
    const a=rows[0],url=releases+'/download/v'+target+'/'+name;
    if(rows.length!==1||a.state!=='uploaded'||a.browser_download_url!==url||
       !Number.isSafeInteger(a.size)||a.size<1||a.size>limit||!/^sha256:[a-f0-9]{64}$/.test(a.digest))fail('metadata');
    return {name,url,size:a.size,sha:a.digest.slice(7)};
  }
  const zip=asset('YingXu-'+target+'-windows-x64.zip',maximum);
  const checksum=asset('YingXu-'+target+'-SHA256.txt',1024,true);
  return {target,page,upgrade:true,zip,checksum};
}
function allowedRedirect(value){
  try {
    const u=new URL(value);
    return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash&&assetHosts.has(u.hostname);
  }catch{return false;}
}
async function response(fetcher,source,signal) {
  let url=source;
  for(let i=0;i<4;i++){
    const r=await fetcher(url,{redirect:'manual',credentials:'omit',cache:'no-store',signal,
      headers:{'User-Agent':'YingXu-Windows-Update','Accept':source===feed?'application/vnd.github+json':'application/octet-stream',
        'Accept-Encoding':'identity'}});
    if(r.status===200&&r.body)return r;
    await r.body?.cancel().catch(()=>{});
    if(r.status===403||r.status===429)fail('limit');
    if(![301,302,303,307,308].includes(r.status))fail('network');
    const next=r.headers.get('location');
    if(source===feed||!allowedRedirect(next))fail('metadata');
    url=next;
  }
  fail('network');
}
async function smallFile(fetcher,url,signal,maxBytes) {
  const r=await response(fetcher,url,signal);
  let size=0;const parts=[];
  for await(const block of r.body){
    size+=block.length;if(size>maxBytes)fail('metadata');
    parts.push(block);
  }
  return Buffer.concat(parts);
}
async function verifyList(fetcher,release,signal){
  const ref=release.checksum;
  if(!ref)return; // The uploaded ZIP's server-calculated digest is mandatory.
  const raw=await smallFile(fetcher,ref.url,signal,1024);
  if(raw.length!==ref.size||createHash('sha256').update(raw).digest('hex')!==ref.sha)fail('integrity');
  const parts=raw.toString('utf8').trim().split(/\s+/);
  if(parts.length!==2||parts[0].toLowerCase()!==release.zip.sha||
     parts[1].replace(/^\*/,'')!==release.zip.name)fail('integrity');
}
async function validCache(file,expected,signal){
  try{
    const info=await io.lstat(file);
    if(!info.isFile()||info.isSymbolicLink()||info.size!==expected.size)return false;
    const hash=createHash('sha256');
    for await (const part of fs.createReadStream(file,{signal}))hash.update(part);
    return hash.digest('hex')===expected.sha;
  }catch(error){if(signal.aborted)throw error;return false;}
}

class SoftwareUpdates {
  constructor({profile,root,current,packaged,send,open,idle,quit,fetcher=globalThis.fetch,
    installer=prepareInstall,background=true,testFolder=null}){
    version(current);
    Object.assign(this,{profile,root,current,packaged,send,open,idle,quit,fetcher,installer,background,testFolder});
    this.dir=path.join(profile,'updates');
    this.file=path.join(this.dir,'preferences.json');
    this.recoveryToken='';
    this.prefs={auto:true,download:false,checkedAt:0,skipped:'',pending:''};
    try{
      const old=JSON.parse(fs.readFileSync(this.file,'utf8'));
      this.prefs.auto=old.auto!==false;this.prefs.download=old.download===true;
      if(Number.isSafeInteger(old.checkedAt)&&old.checkedAt>0&&old.checkedAt<=Date.now())this.prefs.checkedAt=old.checkedAt;
      if(/^[0-9a-f]{32}$/.test(old.recoveryToken))this.recoveryToken=old.recoveryToken;
      if(old.skipped&&compare(old.skipped,current)>0)this.prefs.skipped=old.skipped;
      if(old.pending&&compare(old.pending,current)>0&&old.skipped!==old.pending)this.prefs.pending=old.pending;
    }catch{}
    this.phase=this.prefs.pending?'pending':this.prefs.skipped?'skipped':'idle';
    this.problem='';this.bytes=0;this.stopped=false;this.locked=false;
    this.release=null;this.cached='';this.controller=null;this.timer=null;
    this.lastInstall='';this.backup='';
    this.readReport();
  }
  readReport(){
    try{
      const info=JSON.parse(fs.readFileSync(path.join(this.dir,'result.json'),'utf8'));
      if(!/^[0-9a-f]{32}$/.test(info.token)||!['success','failure','rollback'].includes(info.status))return;
      version(info.from);version(info.target);
      if(info.status==='success'?info.target!==this.current:info.from!==this.current)return;
      this.lastInstall=info.status;
      // A failed boot must not cause the same release to be offered again
      // every day. Consume each receipt once so a manual retry stays in effect.
      if(info.status==='rollback'&&this.recoveryToken!==info.token&&compare(info.target,this.current)>0){
        this.recoveryToken=info.token;
        if(!this.prefs.pending||this.prefs.pending===info.target){
          const recovery={pending:'',skipped:info.target};
          try{this.persist(recovery);}catch{Object.assign(this.prefs,recovery);}
          if(['idle','pending'].includes(this.phase))this.phase='skipped';
        }
      }
      const name=path.basename(this.root)+'.backup-'+info.from+'-'+info.token.slice(0,8);
      if(name===info.backup&&fs.existsSync(path.join(path.dirname(this.root),name,'YingXu.exe')))this.backup=name;
    }catch{}
  }
  report(){
    this.readReport();if(!this.stopped)this.send(this.state());
  }
  state(){
    const r=this.release;
    return {current:this.current,latest:r?.target||this.prefs.pending||'',size:r?.zip?.size||0,bytes:this.bytes,
      phase:this.phase,issue:this.problem,packaged:this.packaged,lastInstall:this.lastInstall,backup:this.backup,...this.prefs};
  }
  set(phase,problem=''){
    this.phase=phase;this.problem=problem;
    if(!this.stopped)this.send(this.state());
    return this.state();
  }
  persist(patch) {
    const next={...this.prefs,...patch};
    fs.mkdirSync(this.dir,{recursive:true});
    const temp=path.join(this.dir,'prefs-'+randomUUID()+'.tmp');
    try{
      fs.writeFileSync(temp,JSON.stringify({...next,recoveryToken:this.recoveryToken}),{flag:'wx',mode:0o600});
      fs.renameSync(temp,this.file);this.prefs=next;
    }catch(error){try{fs.unlinkSync(temp);}catch{}throw error;}
  }
  schedule(ms) {
    clearTimeout(this.timer);
    if(!this.background||!this.packaged||this.stopped||!this.prefs.auto)return;
    this.timer=setTimeout(async()=>{
      if(this.controller||['preparing','installing','ready'].includes(this.phase))return this.schedule(3600000);
      await this.check(false);
    },ms).unref();
  }
  start(){
    // No interval, fetch or scan on the bootstrap path. Once a day while open.
    this.schedule(Math.max(15000,Math.min(day,this.prefs.checkedAt+day-Date.now())));
  }
  async check(manual=true){
    const controller=this.controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort('timeout'),18000);
    let ok=false,auto=false;
    this.bytes=0;this.cached='';this.release=null;this.set('checking');
    try{
      const raw=await smallFile(this.fetcher,feed,controller.signal,524288);
      let data;
      try{data=JSON.parse(raw.toString('utf8'));}catch{fail('metadata');}
      const r=parseRelease(data,this.current);
      this.release=r;
      this.persist({checkedAt:Date.now(),pending:r.upgrade&&(manual||this.prefs.skipped!==r.target)?r.target:'',...(manual?{skipped:''}:{})});
      ok=true;
      if(!r.upgrade)this.set('current');
      else if(this.prefs.skipped===r.target)this.set('skipped');
      else {
        this.set('available');
        auto=!manual&&this.prefs.auto&&this.prefs.download&&this.packaged;
      }
    }catch(e){this.set('error',this.issue(e));}
    finally{clearTimeout(timeout);this.controller=null;this.schedule(ok?day:6*3600000);}
    if(auto&&!this.stopped)return this.download();
    return this.state();
  }
  issue(error) {
    if(error?.updateCode)return error.updateCode;
    if(['ENOSPC','EACCES','EPERM','EROFS','EISDIR','EEXIST','ENOENT'].includes(error?.code))return 'storage';
    return this.controller?.signal.reason==='timeout'?'timeout':'network';
  }
  async download(){
    const r=this.release;
    if(!this.packaged||!r?.upgrade)return this.state();
    const controller=this.controller=new AbortController(),{signal}=controller;
    let timeout,partial='';
    const reset=()=>{clearTimeout(timeout);timeout=setTimeout(()=>controller.abort('timeout'),45000);};
    this.bytes=0;this.cached='';this.set('downloading');reset();
    try {
      await io.mkdir(this.dir,{recursive:true});
      await verifyList(this.fetcher,r,signal);
      const file=path.join(this.dir,r.zip.name);
      if(!await validCache(file,r.zip,signal)){
        const available=await io.statfs(this.dir);
        if(available.bavail*available.bsize<r.zip.size+32*1024*1024)fail('storage');
        const res=await response(this.fetcher,r.zip.url,signal);
        const size=res.headers.get('content-length');
        if(size!==null&&Number(size)!==r.zip.size){await res.body.cancel();fail('integrity');}
        const sum=createHash('sha256');let last=0;
        partial=file+'.'+randomUUID()+'.part';
        const count=new Transform({transform:(part,_,next)=>{
          reset();
          this.bytes+=part.length;
          if(this.bytes>r.zip.size)return next(Object.assign(Error('integrity'),{updateCode:'integrity'}));
          sum.update(part);
          if(Date.now()-last>180){this.set('downloading');last=Date.now();}
          next(null,part);
        }});
        await pipeline(Readable.fromWeb(res.body),count,fs.createWriteStream(partial,{flags:'wx',mode:0o600}),{signal});
        if(this.bytes!==r.zip.size||sum.digest('hex')!==r.zip.sha)fail('integrity');
        signal.throwIfAborted();
        await io.rename(partial,file);partial='';
      }
      signal.throwIfAborted();
      this.bytes=r.zip.size;this.cached=file;this.set('ready');
    }catch(e){
      this.bytes=0;
      if(signal.reason==='cancelled')this.set('available');
      else this.set('downloadError',this.issue(e));
    }finally{
      clearTimeout(timeout);
      if(partial)await io.unlink(partial).catch(()=>{});
      this.controller=null;
    }
    return this.state();
  }
  async install(){
    if(!this.packaged||!this.cached||!this.release?.upgrade||this.phase!=='ready')return this.state();
    this.set('preparing');
    try {
      if(!await this.idle())fail('busy');
      const handoff=await this.installer({profile:this.profile,root:this.root,
        current:this.current,release:this.release,file:this.cached,testFolder:this.testFolder});
      try {
        // A new task may have started while the archive was being validated.
        this.locked=true;
        if(this.stopped||!await this.idle())fail('busy');
        await handoff.commit();
      }catch(error){this.locked=false;handoff.cancel();throw error;}
      this.set('installing');
      this.quit();
    }catch(error){
      const issue=error?.updateCode||'install';
      if(issue==='integrity'){this.cached='';this.set('downloadError',issue);}
      else this.set('ready',issue);
    }
    return this.state();
  }
  async action(op,value) {
    if(op==='state'||this.stopped)return this.state();
    if(this.locked||this.phase==='preparing')return this.state();
    if(op==='cancel'&&this.phase==='downloading'){this.controller?.abort('cancelled');return this.state();}
    if(op==='notes'){await this.open(this.release?.page||releases);return this.state();}
    if(this.controller)return this.state();
    if(['auto','downloadAutomatically'].includes(op)&&typeof value==='boolean'){
      try{this.persist(op==='auto'?{auto:value}:{download:value});}
      catch{return this.set(this.phase,'storage');}
      this.start();return this.set(this.phase);
    }
    if(op==='skip'&&this.release?.upgrade&&['available','downloadError'].includes(this.phase)){
      try{this.persist({skipped:this.release.target,pending:''});}catch{return this.set(this.phase,'storage');}
      return this.set('skipped');
    }
    if(op==='check'&&this.phase!=='ready')return this.check(true);
    if(op==='download'&&['available','downloadError'].includes(this.phase))return this.download();
    if(op==='install')return this.install();
    return this.state();
  }
  close(){this.stopped=true;clearTimeout(this.timer);this.controller?.abort('cancelled');}
}
module.exports={SoftwareUpdates,parseRelease,compare,feed,allowedRedirect,validCache};
