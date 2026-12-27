// Browser adapter contracts using an Electron boundary double; no website access.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const handlers=new Map();
const moduleObject={exports:{}};
const source=fs.readFileSync(path.resolve(__dirname,'../../desktop/electron/online.cjs'),'utf8');
const longTimers=new Map();
function testTimer(callback,delay) {
  if(delay!==90000&&delay!==750)return setTimeout(callback,delay);
  const token=Symbol('download deadline');longTimers.set(token,callback);return token;
}
const wrapper=vm.runInNewContext('(function(require,module,exports){'+source+'\n})',{
  URL,setTimeout:testTimer,clearTimeout:token=>typeof token==='symbol'?longTimers.delete(token):clearTimeout(token),Buffer,process
});
const desktopRequire=require('node:module').createRequire(path.resolve(__dirname,'../../desktop/electron/online.cjs'));
wrapper(name=>name==='electron'?{ipcMain:{handle:(name,handler)=>handlers.set(name,handler)}}:desktopRequire(name),moduleObject,moduleObject.exports);
const {OnlineWindow,safeHttps,zimukuDownloadRedirect}=moduleObject.exports;

(async()=>{
  const {downloadLimit,MIB,MAX_SESSION_BYTES}=desktopRequire('./subtitle-limits.cjs');
  for(const [name,size] of [['Movie.SUP',256],['Movie.srt',8],['Movie.zip',512],['Movie.7Z',512],['Movie.rar',512]]){
    assert.equal(downloadLimit(name),size*MIB);
  }
  assert.equal(MAX_SESSION_BYTES,1024*MIB);
  for(const value of ['http://subhd.me/','file:///C:/example','https://127.0.0.1/','https://[::1]/','https://localhost/','https://device.local/','https://a:b@example.invalid/','https://subhd.me:444/'])assert.equal(safeHttps(value),false,value);
  assert.equal(safeHttps('https://subhd.me/search/Atlas',['subhd.me']),true);
  assert.equal(safeHttps('https://untrusted.example/',['subhd.me']),false);
  const providerHosts=['zimuku.org'],page='https://zimuku.org/dld/1.html',cdn='https://s.zimuku.org/download/test.ass';
  assert.equal(zimukuDownloadRedirect(cdn,page,providerHosts,{}),true);
  assert.equal(zimukuDownloadRedirect(cdn,page,providerHosts,null),false);
  assert.equal(zimukuDownloadRedirect(cdn,'https://zimuku.org/',providerHosts,{}),false);
  assert.equal(zimukuDownloadRedirect('https://s.zimuku.org/',page,providerHosts,{}),false);
  const languages=[],cues=[];
  const manager=new OnlineWindow({request:async()=>({ok:true}),write:()=>{},appearance:()=>({}),setLanguage:value=>languages.push(value),cue:key=>cues.push(key)});
  const mainFrame={origin:'yingxu://app'},contents={mainFrame};manager.window={webContents:contents};
  const changeLanguage=handlers.get('yingxu:online:language');
  const trusted={sender:contents,senderFrame:mainFrame};
  for(const lang of ['en','zh-CN'])changeLanguage(trusted,lang);
  assert.throws(()=>changeLanguage(trusted,'fr'),/INVALID_UI_LANGUAGE/);
  assert.throws(()=>changeLanguage({...trusted,sender:{}},'en'),/INVALID_UI_LANGUAGE/);
  assert.throws(()=>changeLanguage({...trusted,senderFrame:{origin:'https://subhd.me'}},'en'),/INVALID_UI_LANGUAGE/);
  const play=handlers.get('yingxu:online:cue');
  play(trusted,'ready');
  assert.throws(()=>play(trusted,'../audio'),/INVALID_ONLINE_CUE/);
  assert.throws(()=>play({...trusted,sender:{}},'ready'),/INVALID_ONLINE_CUE/);
  assert.throws(()=>play({...trusted,senderFrame:{}},'ready'),/INVALID_ONLINE_CUE/);
  assert.deepEqual(cues,['ready']);
  assert.deepEqual(languages,['en','zh-CN']);
  const request=handlers.get('yingxu:online:request');
  assert.throws(()=>request({sender:contents,senderFrame:mainFrame},'folder.choose',{}),/UNTRUSTED/);
  assert.throws(()=>request({sender:{},senderFrame:mainFrame},'online.query',{}),/UNTRUSTED/);
  await request({sender:contents,senderFrame:mainFrame},'online.query',{});

  const scripts=[];let navigations=0;
  manager.show=async()=>{};
  manager.view={setVisible:()=>{},webContents:{isDestroyed:()=>false,isLoadingMainFrame:()=>false,stop:()=>{},getURL:()=> 'https://subhd.me/',
    loadURL:async()=>{navigations++;},executeJavaScript:async script=>{scripts.push(script);return script==='challenge'?false:script==='candidates'?JSON.stringify({status:'not_results',rows:[]}):{status:'submitted'};}}};
  await manager.search({resume:true,taskId:'task',effectId:'effect',generation:1,
    plan:{home:'https://subhd.me/',hosts:['subhd.me'],challengeScript:'challenge',candidateScript:'candidates',submitScript:'submit'}});
  assert.deepEqual(scripts,['challenge','candidates','submit']);
  assert.equal(manager.ticket.submitted,true);manager.stop();

  // The user clicks while the verified site is still redirecting. Preserve
  // that navigation, then submit once on did-finish-load with the same view.
  let stops=0,onStop;
  manager.view.webContents.once=(event,fn)=>{assert.equal(event,'did-stop-loading');onStop=fn;};
  manager.view.webContents.stop=()=>{stops++;};
  manager.view.webContents.isLoadingMainFrame=()=>true;
  scripts.length=0;
  const redirect={resume:true,taskId:'task',effectId:'redirect',generation:1,
    plan:{home:'https://subhd.me/',hosts:['subhd.me'],challengeScript:'challenge',candidateScript:'candidates',submitScript:'submit'}};
  await manager.search(redirect);
  assert.equal(stops,0);assert.equal(navigations,0);assert.deepEqual(scripts,[]);
  await manager.documentReady();await onStop();
  assert.deepEqual(scripts,['challenge','candidates','submit']);
  assert.equal(manager.ticket.submitted,true);
  scripts.length=0;
  await manager.search(redirect);await onStop();
  assert.deepEqual(scripts,['challenge','candidates','submit']);
  scripts.length=0;
  await manager.search(redirect);manager.stop();await onStop();
  assert.equal(stops,1);assert.deepEqual(scripts,[]);
  manager.view.webContents.isLoadingMainFrame=()=>false;

  // A manual challenge can clear by navigation or in place. No site interaction
  // or second browser result is allowed until the user explicitly resumes.
  const events=[],results=[],probes=[];
  manager.window.isDestroyed=()=>false;
  contents.send=(name,value)=>{if(name==='yingxu:online:verification')events.push(value);};
  manager.write=value=>results.push(value);
  let challenge=true,loading=false,location='https://subhd.me/';
  Object.assign(manager.view.webContents,{getURL:()=>location,isLoadingMainFrame:()=>loading,
    executeJavaScript:async script=>{probes.push(script);return challenge;}});
  const search={resume:true,taskId:'task',effectId:'verification',generation:2,
    plan:{home:location,hosts:['subhd.me'],challengeScript:'probe',candidateScript:'read',submitScript:'submit'}};
  async function tick(){
    const id=manager.verification.timer,fn=longTimers.get(id);
    longTimers.delete(id);await fn();
  }
  await manager.search(search);
  assert.equal(results[0].status,'manual');assert.equal(manager.ticket,null);
  assert.equal(events.at(-1).state,'waiting');
  await tick();challenge=false;await tick();loading=true;await tick();
  loading=false;location+='results';await tick();challenge=null;await tick();
  challenge=false;await tick();assert.equal(events.length,1);
  await tick();assert.equal(events.at(-1).state,'ready');
  assert.equal(events.at(-1).taskId,'task');assert.equal(results.length,1);
  assert.ok(probes.every(script=>script==='probe'));assert.equal(navigations,0);assert.equal(longTimers.size,0);
  challenge=true;await manager.search(search);challenge=false;await tick();await tick();
  assert.equal(events.at(-1).state,'ready','An in-place verification should also trigger the reminder');
  challenge=true;await manager.search(search);
  challenge=false;await tick();
  let settle;manager.view.webContents.executeJavaScript=()=>new Promise(resolve=>{settle=resolve;});
  const cancelled=tick();manager.stop();settle(false);await cancelled;
  assert.equal(events.at(-1).state,'clear');assert.equal(longTimers.size,0);
  manager.view.webContents.executeJavaScript=async()=>true;
  await manager.search(search);manager.verification.until=0;await tick();
  assert.equal(events.at(-1).state,'clear');assert.equal(longTimers.size,0);
  await manager.search(search);location='https://elsewhere.example/';await tick();
  assert.equal(events.at(-1).state,'clear');assert.equal(longTimers.size,0);

  let release;
  manager.show=()=>new Promise(resolve=>{release=resolve;});
  const pending=manager.search({resume:false,plan:{home:'https://subhd.me/',hosts:['subhd.me']}});
  manager.stop();release();await pending;
  assert.equal(navigations,0,'A cancelled window startup must not navigate later');
  assert.equal(manager.ticket,null);
  const pendingArm=manager.arm({taskId:'task',effectId:'download',generation:1,url:'https://subhd.me/a/TEST',hosts:['subhd.me']});
  manager.disarm();release();await pendingArm;
  assert.equal(manager.grant,null);assert.equal(navigations,0,'Cancelled download startup must not regain a grant');
  let url='https://subhd.me/a/TEST',clicks=0,notices=0;
  manager.show=async()=>{};manager.notice=()=>notices++;
  Object.assign(manager.view.webContents,{getURL:()=>url,loadURL:async value=>{url=value;},
    executeJavaScript:async()=>{clicks++;return {status:'clicked'};}});
  await manager.arm({taskId:'task',effectId:'download',generation:2,url,hosts:['subhd.me'],downloadScript:'ordinary-button-only'});
  await manager.downloadReady();await manager.downloadReady();assert.equal(clicks,1,'A repeated load must not click twice');
  url='https://subhd.me/down/TEST';await manager.downloadReady();
  url+='?other';await manager.downloadReady();assert.equal(clicks,2,'Only two ordinary page transitions may be automated');
  manager.disarm();
  await manager.arm({taskId:'task',effectId:'download',generation:3,url:'https://subhd.me/a/TEST',hosts:['subhd.me'],downloadScript:'ordinary-button-only'});
  let finishScript;manager.view.webContents.executeJavaScript=()=>new Promise(resolve=>{finishScript=resolve;});
  const late=manager.downloadReady(),noticeCount=notices;manager.disarm();
  finishScript({status:'manual',message:'old result'});await late;
  assert.equal(notices,noticeCount,'A cancelled page callback must not change the current guidance');
  const failures=[];
  manager.write=frame=>failures.push(frame);
  await manager.arm({taskId:'task',effectId:'deadline',generation:4,url:'https://subhd.me/a/TEST',hosts:['subhd.me']});
  longTimers.get(manager.grantTimer)();
  assert.equal(manager.grant,null);
  assert.equal(failures.at(-1).type,'download.failed');
  assert.equal(failures.at(-1).effectId,'deadline');
  console.log(JSON.stringify({passed:true,checks:['source-policy','zimuku-download-redirect','IPC-whitelist','resume-after-verification','manual-verification-reminder','cancel-during-window-startup','cancel-during-download-startup','bounded-ordinary-download-steps','late-download-guidance-ignored','download-deadline']}));
})().catch(error=>{console.error(error);process.exitCode=1;});
