'use strict';
// Compare the current list handler to a source checkout on the same machine.
// node benchmarks/queue.cjs <baseline-root> [rounds]
const assert=require('node:assert/strict');
const path=require('node:path');
const {performance}=require('node:perf_hooks');
const {TransferCenter}=require('../desktop/electron/transfer-center.cjs');
const {SubtitleFlow}=require('../desktop/electron/subtitle-flow.cjs');
const base=path.resolve(process.argv[2]||'.');
const previous=require(path.join(base,'desktop/electron/transfer-center.cjs'));
const oldFlow=require(path.join(base,'desktop/electron/subtitle-flow.cjs'));
const rounds=Number(process.argv[3])||11;
const {compare}=new Intl.Collator('zh-CN',{numeric:true});
function make(C,F,count,perBatch){
  const dir=path.resolve('Downloads','Sample');
  const c=Object.create(C.prototype);
  c.engine={proc:true};c.tasks=new Map();c.profile='synthetic';c.tuningState=()=>({});
  c.state={dir,batches:Array.from({length:count},(_,i)=>{
    const b={dir:path.join(dir,'Show '+i),id:i+1,title:'剧集 '+i,provider:'quark',expected:perBatch};
    for(let j=0;j<perBatch;j++){
      const id=i*perBatch+j;
      c.tasks.set(id,{id,saveDir:path.join(b.dir,'Season '+Math.floor(j/10)),
        status:j%2?'running':'completed',size:3500000,speed:j%2?87923:0,downloaded:j%2?800:3500000});
    }
    return b;
  })};
  c.flow=new F(c,{});
  return c;
}
async function time(before,after){
  const a=await before(),b=await after();
  assert.deepEqual(a.batches??a,b.batches??b);
  const measured=[[],[]];
  for(let i=-2;i<rounds;i++)for(const index of (i%2?[0,1]:[1,0])){
    const fn=index?after:before;
    const start=performance.now();await fn();
    if(i>=0)measured[index].push(performance.now()-start);
  }
  const [oldMs,newMs]=measured.map(values=>Number(values.sort((a,b)=>a-b)[Math.floor(rounds/2)].toFixed(3)));
  return {oldMs,newMs};
}
(async()=>{
  const results=[];
  for(const [count,n] of [[1,20],[20,25],[100,25]]){
    const a=make(previous.TransferCenter,oldFlow.SubtitleFlow,count,n);
    const b=make(TransferCenter,SubtitleFlow,count,n);
    results.push({batches:count,tasks:count*n,...await time(()=>a.handle('list',{}),()=>b.handle('list',{}))});
  }
  const rows=Array.from({length:1800},(_,i)=>({folder:'Season '+(i*19%20),name:'测试 S01E'+(i*179%2000)+'.mkv'}));
  const sort=cmp=>[...rows].sort((a,b)=>cmp(a.folder,b.folder)||cmp(a.name,b.name));
  const selection=await time(()=>sort((x,y)=>x.localeCompare(y,'zh-CN',{numeric:true})),()=>sort(compare));
  console.log(JSON.stringify({node:process.version,platform:process.platform,rounds,statistic:'median wall time in ms',results,selection:{files:rows.length,...selection}},null,2));
})().catch(e=>{console.error(e);process.exitCode=1;});
