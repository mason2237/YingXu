'use strict';
// Keep the existing, verified Python worker outside the application directory
// for a single Windows restart. No shell, elevation or helper download.
const fs=require('node:fs');
const io=fs.promises;
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');

const tokenPattern=/^[0-9a-f]{32}$/;
const error=updateCode=>Object.assign(new Error(updateCode),{updateCode});
async function workerFiles(root) {
  const rows=(await io.readFile(path.join(root,'SHA256SUMS.txt'),'utf8')).split(/\r?\n/);
  const out=[];
  // The update worker needs only the frozen interpreter, stdlib and extension
  // modules. Exclude unrelated data, especially the frontend and font payload.
  for(const row of rows){
    const match=/^([0-9a-f]{64})  python\/(YingXuBackend\.exe|_internal\/[a-zA-Z0-9_.-]+\.(?:pyd|dll|zip))$/.exec(row);
    if(match)out.push({name:match[2],sha:match[1]});
  }
  if(!out.some(x=>x.name==='YingXuBackend.exe')||!out.some(x=>x.name==='_internal/base_library.zip'))throw error('mixed');
  return out;
}
async function hash(file){
  const sum=createHash('sha256');
  for await (const block of fs.createReadStream(file))sum.update(block);
  return sum.digest('hex');
}
async function realDir(folder){
  const item=await io.lstat(folder);
  return item.isDirectory()&&!item.isSymbolicLink()&&path.relative(folder,await io.realpath(folder))==='';
}
async function forgetWorker(worker,files) {
  // Remove only individually identified copies, never a recursive profile path.
  if(!/^worker-[0-9a-f]{32}$/.test(path.basename(worker))||!await realDir(worker)||
     !await realDir(path.join(worker,'_internal')))return;
  for(const {name,sha} of files){
    const file=path.join(worker,name);
    try{
      if((await io.lstat(file)).isFile()&&await hash(file)===sha)await io.unlink(file);
    }catch{}
  }
  await io.rmdir(path.join(worker,'_internal')).catch(()=>{});
  await io.rmdir(worker).catch(()=>{});
}
function prepareInstall({profile,root,release,testFolder}){
  return (async()=>{
    const token=randomUUID().replaceAll('-','');
    const cache=path.join(profile,'updates'),worker=path.join(cache,'worker-'+token);
    const files=await workerFiles(root);
    if(!await realDir(cache)||!await realDir(root))throw error('storage');
    await io.mkdir(worker);
    try {
      await io.mkdir(path.join(worker,'_internal'));
      for(const {name,sha} of files){
        const file=path.join(root,'python',name),dest=path.join(worker,name);
        if(!(await io.lstat(file)).isFile()||path.relative(file,await io.realpath(file)))throw error('mixed');
        const bytes=await io.readFile(file);
        if(createHash('sha256').update(bytes).digest('hex')!==sha)throw error('mixed');
        await io.writeFile(dest,bytes,{flag:'wx'});
      }
    }catch(e){
      await forgetWorker(worker,files).catch(()=>{});
      throw error(e.updateCode||'storage');
    }
    return new Promise((resolve,reject)=>{
      const env={...process.env,PYINSTALLER_RESET_ENVIRONMENT:'1',PYTHONUTF8:'1'};
      delete env.PYTHONPATH;delete env.PYTHONHOME;delete env.ELECTRON_RUN_AS_NODE;
      // Windows terminates ordinary Node child jobs when the parent exits.
      // This worker must survive that exact exit. It still requires both
      // the explicit commit handshake and the pinned parent to exit first.
      const child=spawn(path.join(worker,'YingXuBackend.exe'),['--portable-update'],
        {cwd:worker,env,windowsHide:true,detached:true,stdio:['pipe','pipe','ignore']});
      const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
      let ready=false,committed=false,aborted=false,done=null,refuse=null;
      const timer=setTimeout(()=>cancel('timeout'),240000);
      function cancel(issue='install') {
        if(committed||aborted)return;
        aborted=true;clearTimeout(timer);child.stdin.end();
        const reason=error(issue);reject(reason);refuse?.(reason);
      }
      child.once('error',()=>cancel('install'));
      child.stdin.on('error',()=>cancel('install'));
      child.once('close',()=>{
        if(committed)return;
        cancel('install');
        void forgetWorker(worker,files).catch(()=>{});
      });
      lines.on('line',line=>{
        if(aborted||line.length>1024)return;
        let event;try{event=JSON.parse(line);}catch{return cancel();}
        if(event.status==='failed')return cancel(event.code);
        if(event.status==='ready'&&!ready){
          ready=true;
          resolve({cancel,commit:()=>new Promise((yes,no)=>{
            if(aborted||done)return no(error('install'));
            done=yes;refuse=no;
            child.stdin.write('install-'+token+'\n');
          })});
        }else if(event.status==='committed'&&done){
          committed=true;clearTimeout(timer);lines.close();child.stdout.destroy();child.stdin.end();child.unref();
          done();
        }
      });
      child.stdin.write(JSON.stringify({version:release.target,size:release.zip.size,sha:release.zip.sha,
        testFolder:testFolder||null})+'\n');
    });
  })();
}

async function updateLoaded({root,profile,token,current}) {
  const cache=path.join(profile,'updates');
  if(!tokenPattern.test(token||''))return;
  if(!await realDir(cache))return;
  await io.writeFile(path.join(cache,'boot-'+token),'ready',{flag:'wx'});
  // Wait for the previous helper to write its receipt and release its files.
  setTimeout(async()=>{
    try{
      const receipt=JSON.parse(await io.readFile(path.join(cache,'result.json'),'utf8'));
      if(receipt.token!==token)return;
      let original=root;
      if(receipt.status==='success'){
        if(receipt.target!==current||!/^\d+\.\d+\.\d+$/.test(receipt.from))return;
        const expected=path.basename(root)+'.backup-'+receipt.from+'-'+token.slice(0,8);
        if(receipt.backup!==expected)return;
        original=path.join(path.dirname(root),expected);
        const zip=path.join(cache,'YingXu-'+current+'-windows-x64.zip');
        if((await io.lstat(zip)).isFile()&&await hash(zip)===receipt.sha)await io.unlink(zip);
      }
      await forgetWorker(path.join(cache,'worker-'+token),await workerFiles(original));
    }catch{/* A locked update cache is harmless. Leave it for manual inspection. */}
  },4500).unref();
}
module.exports={prepareInstall,updateLoaded,workerFiles};
