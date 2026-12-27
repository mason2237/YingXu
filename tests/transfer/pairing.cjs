'use strict';
// Deterministic, disk-free state tests. The packaged checks exercise the real
// transfer provider, desktop IPC and pinned file handles separately.
const assert=require('node:assert/strict');
const {SubtitleFlow,canRetry}=require('../../desktop/electron/subtitle-flow.cjs');
const {TransferCenter}=require('../../desktop/electron/transfer-center.cjs');

function setup(){
  const batch={id:'c'.repeat(32),provider:'torrent',hasVideo:true};
  const events=[];
  const owner={profile:'private-test',state:{batches:[batch]},engine:{},save(){},view:b=>({state:'completed',subtitles:owner.flow.info(b)}),
    getBatch:id=>{assert.equal(batch.id,id);return batch},send:type=>events.push(type)};
  const flow=owner.flow=new SubtitleFlow(owner,{kind:()=> 'video'});
  const video={id:'v1',name:'Show.S01E01.mkv',path:'Show.S01E01.mkv',size:1000};
  flow.attach(batch,{entries:[video]},[video],{enabled:true,language:'bilingual'});
  return {batch,f:batch.subtitles,flow,events,owner};
}
async function check(){
  const {batch,f,flow,owner}=setup();
  assert.deepEqual(flow.prefs,{enabled:true,language:'bilingual',sounds:true,autoScan:false,soundMode:'full',soundVolume:50,soundPack:'classic'});
  for(const soundPack of ['../wood',1,null,'other',false])assert.throws(()=>flow.preferences({soundPack}));
  flow.preferences({soundPack:'crystal'});
  assert.equal(flow.prefs.soundPack,'crystal');
  for(const soundVolume of [null,-1,101,'40',4.5,true])assert.throws(()=>flow.preferences({soundVolume}));
  for(const soundMode of ['off',1,false,'FULL'])assert.throws(()=>flow.preferences({soundMode}));
  owner.state.subtitlePrefs={sounds:false,soundVolume:975,soundMode:'future'};
  const migrated=new SubtitleFlow(owner,{}).prefs;
  assert.equal(migrated.sounds,false);assert.equal(migrated.soundVolume,50);assert.equal(migrated.soundMode,'full');
  flow.preferences({soundMode:'essential',soundVolume:0});
  assert.deepEqual(new SubtitleFlow(owner,{}).prefs,flow.prefs);
  flow.preferences({soundVolume:100});
  assert.throws(()=>flow.preferences({sounds:'yes'}));
  assert.throws(()=>flow.preferences({language:'auto'}));
  flow.preferences({enabled:false,language:'zh-Hant',sounds:false,autoScan:true});
  assert.deepEqual(new SubtitleFlow(owner,{}).prefs,flow.prefs);
  assert.equal(f.language,'bilingual'); // A preference change affects new submissions only.
  let releases;
  flow.inventory=async()=>{
    flow.notify(batch,'search');await new Promise(resolve=>{releases=resolve});
    f.rows=[{key:'1',state:'matched',result:{created:false}}];
    return new Map();
  };
  flow.reconcile();
  assert.equal(flow.running.size,1);
  for(let i=0;i<8;i++)flow.reconcile();
  assert.equal(f.round,1);
  const done=flow.running.get(batch.id).promise;
  releases();await done;
  for(let i=0;i<8;i++)flow.reconcile();
  assert.equal(f.round,1);assert.equal(f.stage,'matched');
  const claim=type=>TransferCenter.prototype.handle.call(owner,'claimNotice',{type,id:batch.id});
  assert.equal(await claim('error'),false);
  assert.equal(await claim('finish'),true);assert.equal(await claim('finish'),false);
  await assert.rejects(flow.action(batch,{action:'undo',confirmed:true,revision:f.revision}));
  assert(canRetry(Error('连接超时')));assert(!canRetry(Error('获取验证码超时')));
  assert(!canRetry(Error('HTTP 403')));assert(!canRetry(Error('429')));
  assert(!canRetry(Object.assign(Error('网络超时'),{permanent:true})));
  const delays=[];
  flow.sleep=async ms=>{delays.push(ms)};
  let attempts=0;
  await assert.rejects(flow.retry(batch,{},'fetch',()=>{attempts++;throw Error('连接超时')}));
  assert.deepEqual(delays,[1300,3400]);assert.equal(attempts,3);
  f.rows=[{key:'1',state:'chosen'},{key:'2',state:'chosen'}];
  const jobs=f.rows.map(row=>({row,source:{}})),calls=[];
  flow.worker=async(b,action,{jobs})=>{
    calls.push(jobs.map(j=>j.row.key));
    return jobs.map(({row})=>row.key==='1'?{key:row.key,error:'文件占用',transient:true}:{key:row.key,data:{ok:true}});
  };
  await flow.phase(batch,{},'verify',jobs);
  assert.deepEqual(calls,[['1','2'],['1'],['1']]);
  assert.equal(f.rows[0].state,'failed');assert.deepEqual(jobs[1].proof,{ok:true});
  f.rows[1].state='matched';flow.finish(batch);
  assert.equal(f.stage,'failed');assert.equal(flow.info(batch).review,1);
  assert.equal(await claim('error'),true);assert.equal(await claim('error'),false);
  await assert.rejects(flow.action(batch,{action:'keep',row:'1',revision:f.revision-1}));
  await flow.action(batch,{action:'keep',row:'1',revision:f.revision});
  assert.equal(await claim('finish'),false);
  const s=setup();
  await s.flow.action(s.batch,{action:'cancel'});s.flow.reconcile();
  assert.equal(s.f.stage,'cancelled');assert.equal(s.f.round,0);
  console.log('PASS: preferences, event replay, notice claims, authorization failures, retry budget, partial failure, stale action, cancel.');
}
check().catch(error=>{console.error(error);process.exitCode=1});
