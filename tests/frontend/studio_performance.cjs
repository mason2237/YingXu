const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const load=part=>import('data:text/javascript;base64,'+fs.readFileSync(path.join(__dirname,'../../frontend/js/'+part+'.js')).toString('base64'));
(async()=>{
  const {FrameBudget,gradeFrames,hardwareLimit}=await load('components/performance-mode');
  assert.equal(hardwareLimit(4,8),'cpu');
  assert.equal(hardwareLimit(8,2),'memory');
  assert.equal(hardwareLimit(0,undefined),'');
  const budget=new FrameBudget();
  const fast=Array(14).fill(16.6),slow=Array(14).fill(39);
  assert.equal(gradeFrames([...fast.slice(1),98]),'fast');
  assert.equal(budget.level,'full');
  assert.equal(budget.observe(slow,100),false);
  assert.equal(budget.observe(slow,4800),true);
  assert.equal(budget.level,'light');
  for(const t of [9800,14800,19800])assert.equal(budget.observe(fast,t),false);
  assert.equal(budget.observe(fast,38000),true);
  budget.select('full');
  budget.observe(slow,45000);budget.observe(slow,53000);
  assert.equal(budget.level,'full');
  const weak=new FrameBudget('cpu');
  assert.equal(weak.level,'light');weak.select('full');assert.equal(weak.level,'full');
  weak.select('auto');assert.equal(weak.level,'light');
  const {palette}=await load('studio-theme');
  const brightness=hex=>hex.slice(1).match(/../g).map(s=>parseInt(s,16)/255).reduce(
    (sum,x,i)=>sum+[.2126,.7152,.0722][i]*(x<=.04045?x/12.92:((x+.055)/1.055)**2.4),0);
  for(const input of ['#ffffff','#ffff00','#000000','#4169ed','#00ff00','#ffeeee','invalid','#cc4fa3']){
    const a=palette(input),b=palette(input,true);
    assert.ok(1.05/(brightness(a.primary)+.05)>4.5);
    assert.ok(brightness(a.ink)<.13&&brightness(b.ink)>.48);
  }
  const {transferRefresh}=await load('components/transfer-refresh');
  let hidden=true,downloads=true,calls=0,clock=new Map(),token=0,resolve;
  let busy=false;
  const updates=transferRefresh({refresh:async()=>{calls++;if(busy)await new Promise(done=>resolve=done);},
    hidden:()=>hidden,visible:()=>downloads&&!hidden,
    schedule:(callback,delay)=>{clock.set(++token,{delay,callback});return token;},clear:id=>clock.delete(id)});
  async function run(){
    for(const [id,entry] of [...clock]){clock.delete(id);entry.callback();}
    await new Promise(r=>setImmediate(r));
  }
  for(let i=0;i<10000;i++)updates.event('progress');
  assert.equal(clock.size,0);
  updates.event('tasks');await run();assert.equal(calls,1);
  hidden=false;updates.visibility();await run();assert.equal(calls,2);
  downloads=false;
  for(let i=0;i<10000;i++)updates.event('progress');
  assert.equal(clock.size,0);
  downloads=true;updates.visibility();await run();assert.equal(calls,3);
  for(let i=0;i<10000;i++)updates.event('progress');
  assert.equal(clock.size,1);assert.equal(clock.get(token).delay,350);
  updates.event('preferences');assert.equal(clock.size,1);assert.equal(clock.get(token).delay,16);
  busy=true;await run();assert.equal(calls,4);
  updates.event('progress');updates.event('subtitles');assert.equal(clock.size,0);
  busy=false;resolve();await new Promise(r=>setImmediate(r));
  assert.equal(clock.size,1);assert.equal(clock.get(token).delay,16);
  await run();assert.equal(calls,5);
  updates.event('progress');hidden=true;updates.visibility();assert.equal(clock.size,0);
  updates.dispose();
  console.log('PASS: frame adaptation and recovery, color contrast, 30000 coalesced progress events, hidden and in-flight state delivery.');
})().catch(error=>{console.error(error);process.exitCode=1;});
