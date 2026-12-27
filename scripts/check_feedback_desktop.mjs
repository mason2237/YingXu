// Real Electron, Web Audio, native backend and generated media only. No cloud or user profile.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {once} from 'node:events';
import {setTimeout as pause} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {CdpClient} from './cdp_client.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const packaged=process.argv[2] && path.resolve(process.argv[2]);
const tests=path.join(root,'work/test-results');
fs.mkdirSync(tests,{recursive:true});
const out=fs.mkdtempSync(path.join(tests,'feedback-')),profile=path.join(out,'profile');
const folders=['北港','南湾','新桥'].map(name=>path.join(out,name,'第一季'));
for(const [i,dir] of folders.entries()){
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'Harbor.S01E01.1080p.mkv'),'temporary media '+i);
  fs.writeFileSync(path.join(dir,'Harbor.S01E01.chs.srt'),'1\n00:00:01,000 --> 00:00:02,000\n镜头 '+(i===2?1:i)+'\n');
}
const snapshot=()=>folders.map(dir=>Object.fromEntries(fs.readdirSync(dir).map(name=>[name,fs.readFileSync(path.join(dir,name),'utf8')])));
const before=snapshot(),errors=[],report={packaged:!!packaged};
const env={...process.env};
delete env.ELECTRON_RUN_AS_NODE;
if(packaged)delete env.YINGXU_PYTHON;
const logs=fs.openSync(path.join(out,'runtime.log'),'a');
let page,child,base;

async function until(fn,name){
  const end=performance.now()+28000;
  let last;
  while(performance.now()<end){
    if(child?.exitCode!=null)throw Error('Early exit while waiting for '+name);
    try{const res=await fn();if(res)return res;}catch(e){last=e;}
    await pause(60);
  }
  throw Error('Timed out at '+name+' '+(last?.message||'')+' '+errors.join(','));
}
async function evaluate(expression){
  const r=await page.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,userGesture:true});
  if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);
  return r.result.value;
}
const wait=expression=>until(()=>evaluate(expression),expression);
const tap=id=>evaluate("byId("+JSON.stringify(id)+").click();true");
const ready=async()=>{
  await wait("document.documentElement.dataset.desktopBoot==='ready' && !document.getElementById('sound-shortcut').hidden");
  await evaluate("window.byId=id=>document.getElementById(id); true");
};
async function start(){
  const service=net.createServer();service.listen(0,'127.0.0.1');await once(service,'listening');
  const port=service.address().port;await new Promise(r=>service.close(r));
  base='http://127.0.0.1:'+port;
  const program=packaged||env.YX_ELECTRON||path.join(root,'work/tools/electron-45.0.0/electron.exe');
  child=spawn(program,[...(packaged?[]:[path.join(root,'desktop/electron')]),'--diagnostics','--test-background',
    '--profile='+profile,...folders.map(f=>'--test-folder='+f),'--mute-audio','--force-device-scale-factor=1',
    '--autoplay-policy=no-user-gesture-required','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows',
    '--remote-debugging-port='+port,'--remote-debugging-address=127.0.0.1'],{env,cwd:root,windowsHide:true,stdio:['ignore',logs,logs]});
  const main=await until(async()=>(await (await fetch(base+'/json/list')).json()).find(t=>t.url==='yingxu://app/workspace.html'),'startup');
  page=await CdpClient.open(main.webSocketDebuggerUrl);
  page.on('Runtime.exceptionThrown',event=>errors.push(event.exceptionDetails.exception?.description||event.exceptionDetails.text));
  page.on('Runtime.consoleAPICalled',event=>{if(event.type==='error')errors.push(event.args.map(a=>a.value).join(' '));});
  await page.send('Runtime.enable');
  await ready();
}
async function close(){
  page?.close();page=null;
  if(!child||child.exitCode!==null)return;
  let browser;
  try{
    const info=await (await fetch(base+'/json/version')).json();
    browser=await CdpClient.open(info.webSocketDebuggerUrl);
    await browser.send('Browser.close').catch(()=>{});
    for(let i=0;i<100 && child.exitCode===null;i++)await pause(55);
    assert.equal(child.exitCode,0,'clean application shutdown');
  }finally{browser?.close();if(child.exitCode===null)child.kill();}
}
async function previewCheck(){
  await wait("byId('preview-dialog').open && !byId('preview-ack').disabled");
  const metrics=await evaluate("(()=>{const a=byId('preview-ack'),b=byId('execute-button'),x=a.getBoundingClientRect(),y=b.getBoundingClientRect();return {disabled:b.disabled,checked:a.checked,dx:Math.round(y.x-x.right),dy:Math.round(y.y+y.height/2-x.y-x.height/2),width:Math.round(x.width)};})()");
  assert.equal(metrics.checked,false);assert.equal(metrics.disabled,true);
  assert.ok(metrics.dx>=4&&metrics.dx<=16&&Math.abs(metrics.dy)<=2&&metrics.width>=18,JSON.stringify(metrics));
  await evaluate("document.querySelector('.approval-check span').click()");
  assert.equal(await evaluate("byId('preview-ack').checked && !byId('execute-button').disabled"),true);
  return metrics;
}

try{
  await start();
  await page.send('Emulation.setFocusEmulationEnabled',{enabled:true});
  await wait("!byId('updates-button').hidden");
  await tap('updates-button');
  await wait("byId('updates-dialog').open&&byId('updates-auto').checked");
  assert.equal(await evaluate("byId('updates-download').checked"),false);
  await tap('updates-download');
  await wait("yingxuHost.updates.action('state').then(s=>s.download)");
  await tap('updates-auto');
  await wait("byId('updates-download').disabled");
  await evaluate("document.querySelector('#updates-dialog [data-close]').click()");
  await wait("!byId('updates-dialog').open");
  await tap('appearance-button');
  await wait("byId('appearance-dialog').open");
  await tap('look-style');
  await wait("!byId('style-settings').hidden");
  await evaluate("document.querySelectorAll('#style-swatches button')[1].click()");
  await wait("yingxuHost.appearance.getState().then(s=>s.accent==='#008b81')");
  await evaluate("const f=byId('style-frost');f.value=71;f.dispatchEvent(new Event('input'));f.dispatchEvent(new Event('change'));true");
  await wait("yingxuHost.appearance.getState().then(s=>s.frost===71)");
  await evaluate("document.querySelector('[data-quality=light]').click()");
  await wait("document.documentElement.dataset.effectsLevel==='light'");
  if(!await evaluate("document.hidden||matchMedia('(prefers-reduced-motion: reduce)').matches")){
    assert.equal(await evaluate("byId('preview-download').click();!!byId('style-mark').querySelector('.complete-seal')"),true);
    assert.equal(await evaluate("byId('preview-rename').click();!!byId('style-filename').querySelector('.name-original')"),true);
    await wait("!document.querySelector('#style-settings .complete-seal,#style-settings .name-original')");
    report.outcomes=true;
  }
  await tap('look-visuals');
  if(!await evaluate("byId('motion-setting').checked"))await tap('motion-setting');
  await wait("document.documentElement.dataset.reduced==='true'");
  await tap('look-style');
  assert.equal(await evaluate("byId('preview-download').click();byId('preview-rename').click();!!document.querySelector('#style-settings .complete-seal,#style-settings .name-original')"),false);
  report.reduced=true;
  await tap('look-sounds');
  const cues=await evaluate("Array.from(document.querySelectorAll('#sound-library [data-cue]'),n=>n.dataset.cue)");
  assert.equal(new Set(cues).size,20);
  await pause(450);
  // Observe real, decoded PCM at source start. OS audio is muted for this test only.
  await evaluate("window.plays=[];window.originalStart=AudioBufferSourceNode.prototype.start; AudioBufferSourceNode.prototype.start=function(...args){originalStart.apply(this,args);plays.push([this.buffer.duration,Math.max(...this.buffer.getChannelData(0).slice(0,24000))])};true");
  let decoded=0;
  for(const pack of ['classic','wood','crystal']){
    if(pack!=='classic'){
      const before=await evaluate('plays.length');
      await evaluate("document.querySelector('[data-pack="+pack+"]').click()");
      await wait("plays.length>"+before);
    }
    await wait("byId('sound-settings').dataset.pack==='"+pack+"'");
    await evaluate('plays.length=0');
    for(const [index,cue] of cues.entries()){
      await evaluate("document.querySelector('[data-cue="+cue+"]').click()");
      await wait("plays.length==="+(index+1));
      const [seconds,peak]=await evaluate('plays.at(-1)');
      assert.ok(seconds>.04&&seconds<.65&&peak>.01&&peak<.95,cue);
      await wait("Math.abs(parseInt(byId('sound-time').textContent)-plays.at(-1)[0]*1000)<2");
    }
    decoded+=cues.length;
  }
  report.decodedCues=decoded;
  assert.equal(await evaluate("byId('sound-wave').getAnimations({subtree:true}).length"),0);
  await tap('ui-sounds');await tap('sound-replay');
  await evaluate("document.querySelector('[data-cue=scan]').click()");await pause(120);
  assert.equal(await evaluate('plays.length'),20);
  await tap('ui-sounds');await wait('plays.length===21');
  await evaluate("for(const [name,val] of [['volume','18'],['mode','essential'],['volume','37']]){let control=byId('sound-'+name);control.value=val;control.dispatchEvent(new Event('input',{bubbles:true}));control.dispatchEvent(new Event('change',{bubbles:true}));}");
  await wait("(async()=>{const p=(await yingxuHost.transfers.call('list')).data.subtitlePrefs;return p.soundVolume===37 && p.soundMode==='essential'&&p.sounds})()");
  await evaluate("document.querySelector('#appearance-dialog [data-close]').click()");
  await wait("!byId('appearance-dialog').open");
  await tap('empty-action');
  const files=n=>"byId('file-list').getAttribute('aria-rowcount')==='"+n+"' && !byId('scan-button').disabled && document.querySelectorAll('.source-folder').length==="+n;
  await wait(files(3));
  assert.equal(await evaluate("new Set(Array.from(document.querySelectorAll('.source-folder'),x=>x.innerText)).size"),3);
  await tap('duplicates-button');await wait("byId('duplicates-dialog').open");
  assert.equal(await evaluate("byId('duplicates-videos').checked"),false);
  await tap('duplicates-start');
  await wait("document.querySelectorAll('#duplicates-list .duplicate-item').length===2");
  assert.deepEqual(snapshot(),before);
  await evaluate("document.querySelector('#duplicates-dialog [data-close]').click()");
  await wait("!byId('duplicates-dialog').open&&!byId('open-folder-button').disabled");
  report.duplicates=true;
  await tap('open-folder-button');await wait("byId('folders-dialog').open");
  await evaluate("byId('folder-list').querySelector('input').click()");
  await tap('keep-folders');await wait(files(2));
  await tap('add-folders-button');await wait(files(3));
  report.folderCount=3;report.keepAndAppend=true;
  assert.deepEqual(before,snapshot());
  await close();
  await start();await wait(files(3));
  assert.deepEqual(await evaluate("[byId('sound-volume').value,byId('sound-mode').value,byId('ui-sounds').checked,byId('motion-setting').checked]"),['37','essential',true,true]);
  assert.deepEqual(await evaluate("[byId('sound-settings').dataset.pack,byId('style-color').value,byId('style-frost').value,document.documentElement.dataset.effectsLevel]"),['crystal','#008b81','71','light']);
  assert.deepEqual(await evaluate("yingxuHost.updates.action('state').then(s=>[s.auto,s.download])"),[false,true]);
  await evaluate("yingxuHost.appearance.update({effectsMode:'full'})");
  await wait("document.documentElement.dataset.effectsLevel==='full'");
  report.restored=true;report.updates=true;
  await tap('preview-button');
  report.apply=await previewCheck();
  // Closing an approved preview must not execute it or carry consent to a new plan.
  await evaluate("document.querySelector('#preview-dialog [data-close]').click()");
  await wait("!byId('preview-dialog').open && !byId('preview-button').disabled");
  assert.deepEqual(before,snapshot());
  await tap('preview-button');
  assert.deepEqual(await previewCheck(),report.apply);
  report.approvalReset=true;
  assert.deepEqual(before,snapshot());
  await tap('execute-button');
  await wait("byId('history-dialog').open && !byId('undo-record').hidden && !byId('undo-record').disabled");
  for(const [i,files] of snapshot().entries()){
    const sub=Object.keys(files).find(name=>name.endsWith('.srt'));
    assert.ok(sub.includes('1080p'));assert.equal(files[sub],before[i]['Harbor.S01E01.chs.srt']);
  }
  await evaluate("yingxuHost.appearance.update({theme:'dark',uiLanguage:'en'})");
  await page.send('Emulation.setDeviceMetricsOverride',{width:940,height:700,deviceScaleFactor:1,mobile:false});
  await wait("document.documentElement.lang==='en'");
  await tap('undo-record');
  report.undo=await previewCheck();assert.equal(await evaluate('innerWidth'),940);
  await tap('execute-button');
  await wait("!byId('preview-dialog').open && byId('history-dialog').open && byId('undo-record').hidden");
  assert.deepEqual(before,snapshot());
  report.roundTrip=true;
  assert.deepEqual(errors,[]);
  await close();report.passed=true;
  console.log(JSON.stringify(report));
}catch(e){
  process.exitCode=1;
  console.error(e.stack,errors,await evaluate('document.body.innerText.slice(-700)').catch(()=>null),out);
}finally{
  await close().catch(e=>{console.error(e);process.exitCode=1;});
  fs.closeSync(logs);
  fs.writeFileSync(path.join(out,'result.json'),JSON.stringify({...report,errors},null,2)+'\n');
}
