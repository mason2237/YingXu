'use strict';
// Read-only differential tests. No engine, transfers or actual files.
const {TransferCenter}=require('../../desktop/electron/transfer-center.cjs');
const {SubtitleFlow}=require('../../desktop/electron/subtitle-flow.cjs');
const assert=require('node:assert/strict');
const path=require('node:path');

const dir=path.resolve('synthetic','播放 列表');
const paths=['Studio','Studio.1','Studio (copy)','Studio/Season 1','光影','studio','Studio'];
const owner=Object.create(TransferCenter.prototype);
owner.state={dir,batches:paths.map((name,i)=>({id:i+1,title:name,dir:path.join(dir,name),expected:1,provider:'quark'}))};
owner.profile='test';
owner.flow=new SubtitleFlow(owner,{});
owner.engine={proc:true};owner.tuningState=()=>({});
const task=(id,saveDir)=>({id,saveDir,status:'running',speed:42,size:100,downloaded:27});
const folders=['studio','Studio','Studio/../光影','Studio/Season 1/E01','Studio.1/Season 01',
  'Studio.10','Studio 1','Studio/Season 11','Studio/Season 1','Studio/Season 1/','Studio/Season 1/已处理',
  'StudioNight','Studio/Season 1/../../光影','../unrelated','STUDIO/SEASON 1'];
owner.tasks=new Map(folders.map((folder,i)=>[i,task(i,path.join(dir,folder))]));
owner.tasks.set(500,task(500,path.join(dir,'Studio')+path.sep));
if(process.platform==='win32'){
  owner.state.batches.push({id:40,title:'share',dir:'\\\\server\\media\\Studio',expected:1});
  owner.tasks.set(501,task(501,'\\\\server\\media\\Studio\\Season'));
  owner.tasks.set(502,task(502,'E:\\other\\Studio'));
}
async function check(){
  const matches=owner.groupTasks();
  for(const b of owner.state.batches)assert.deepEqual(matches.get(b),owner.tasksFor(b));
  const expected=owner.state.batches.filter(b=>b.id!==owner.creatingId).map(b=>owner.view(b));
  const actual=(await owner.handle('list',{})).batches;
  assert.deepEqual(actual,expected);
}
(async()=>{
  await check();
  owner.tasks.get(0).saveDir=path.join(dir,'Studio.1');
  owner.tasks.delete(5);owner.creatingId=2;
  await check();
  owner.state.batches[3].dir=path.join(dir,'Studio','Season 2');
  await check();
  const b=owner.state.batches[0];
  const rows=[{state:'matched',result:{created:true}},{state:'failed',identity:'E02'},
    {state:'pending'},{state:'matched'},{state:'kept'},{state:'pending'}];
  b.subtitles={stage:'pending',rows,videos:rows,revision:8};
  const info=owner.flow.info(b);
  assert.deepEqual([info.matched,info.pending,info.failed,info.review,info.undoable,info.sample.identity],[2,2,1,3,1,'E02']);
  await check();
  const before=owner.state.batches.splice(2);
  assert.equal(owner.groupTasks(),null);
  assert.deepEqual((await owner.handle('list',{})).batches,[owner.view(b)]);
  owner.state.batches.push(...before);
  console.log('Queue snapshots agree with live checks for nested, repeated, moved, excluded and unrelated tasks.');
})().catch(e=>{console.error(e);process.exitCode=1;});
