// Measure short bursts after real interaction. Never schedule an idle or
// background sampling loop. A single expensive frame cannot flip a setting.
export function hardwareLimit(cpu,memory) {
  if(cpu>0&&cpu<=4)return 'cpu';
  if(memory>0&&memory<4)return 'memory';
  return '';
}
export function gradeFrames(times) {
  if(times.length<10)return 'neutral';
  const sorted=[...times].sort((a,b)=>a-b);
  const median=sorted[Math.floor(sorted.length/2)];
  const slow=times.filter(t=>t>29).length;
  if(median>=28||slow>=times.length*.42)return 'slow';
  if(median<21&&slow<=1)return 'fast';
  return 'neutral';
}
export class FrameBudget {
  constructor(limit='') {
    this.limit=limit;this.manual='auto';this.slow=0;this.fast=0;
    this.limited=false;this.since=-Infinity;
  }
  select(mode) {
    if(this.manual===mode)return;
    this.manual=mode;this.limited=false;this.fast=this.slow=0;
  }
  get reason() {
    return this.manual!=='auto'?'manual':this.limit||(this.limited?'frames':'normal');
  }
  get level() {
    return this.manual==='auto'?(this.limit||this.limited?'light':'full'):this.manual;
  }
  observe(times,now) {
    if(this.manual!=='auto'||this.limit)return false;
    const grade=gradeFrames(times);
    this.fast=grade==='fast'?this.fast+1:0;
    this.slow=grade==='slow'?this.slow+1:0;
    if(!this.limited&&this.slow>=2){
      this.limited=true;this.since=now;this.fast=this.slow=0;return true;
    }
    if(this.limited&&this.fast>=3&&now-this.since>=30000){
      this.limited=false;this.fast=this.slow=0;return true;
    }
    return false;
  }
}

export function adaptiveEffects(initial, signal, changed) {
  const root=document.documentElement;
  const budget=new FrameBudget(hardwareLimit(navigator.hardwareConcurrency,navigator.deviceMemory));
  let id=0,next=0;
  const idle=()=>document.hidden||root.dataset.nativeHidden==='true';
  const apply=()=>{
    root.dataset.effectsLevel=budget.level;
    root.dataset.effectsReason=budget.reason;
  };
  function cancel() {cancelAnimationFrame(id);id=0;}
  function select(mode) {cancel();budget.select(mode||'auto');apply();}
  function measure(){
    if(id||idle()||budget.manual!=='auto'||budget.limit||performance.now()<next||
      root.dataset.reduced==='true')return;
    const times=[];
    let last;
    function frame(time){
      id=0;
      if(idle()||signal.aborted||root.dataset.reduced==='true')return;
      if(last!==undefined) {
        const elapsed=time-last;
        if(elapsed>200||elapsed<1)return;
        times.push(elapsed);
      }
      last=time;
      if(times.length<14){id=requestAnimationFrame(frame);return;}
      next=performance.now()+3500;
      if(budget.observe(times,performance.now())){apply();changed();}
    }
    id=requestAnimationFrame(frame);
  }
  select(initial);
  for(const name of ['pointerup','keydown','wheel'])
    document.addEventListener(name,measure,{capture:true,passive:true,signal});
  for(const name of ['visibilitychange','yingxu:visibilitychange'])
    document.addEventListener(name,()=>{if(idle())cancel();},{signal});
  signal.addEventListener('abort',cancel,{once:true});
  return {select,budget};
}
