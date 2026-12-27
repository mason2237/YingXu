import {animateOnce,motionAllowed} from './interaction.js';
import {sounds} from './interface-sounds.js';

// Keep the emphasis on the affected icon or value, never translate the entire
// work surface, focus target or scrolling list during a status change.
const spring='cubic-bezier(.21,.78,.26,1)';
const palette={error:'var(--danger)',review:'var(--warning)',confirm:'var(--warning)',
  match:'var(--success)',save:'var(--success)',finish:'var(--success)',ready:'var(--success)'};
const beats={
  error:[{translate:'0'},{translate:'-3px'},{translate:'2px'},{translate:'-1px'},{translate:'0'}],
  review:[{rotate:'0deg'},{rotate:'-9deg'},{rotate:'7deg'},{rotate:'-3deg'},{rotate:'0deg'}],
  undo:[{rotate:'58deg',scale:'.74'},{rotate:'-9deg',scale:'1.09'},{rotate:'0deg',scale:'1'}],
  enqueue:[{translate:'0 -6px',opacity:.6},{translate:'0 2px'},{translate:'0',opacity:1}],
  import:[{translate:'-6px 0',opacity:.6},{translate:'2px 0'},{translate:'0',opacity:1}],
  pause:[{scale:'1'},{scale:'.84 1.06'},{scale:'1'}],
  resume:[{translate:'-4px 0'},{translate:'2px 0'},{translate:'0'}],
  scan:[{rotate:'-22deg',scale:'.8'},{rotate:'11deg',scale:'1.06'},{rotate:'0deg',scale:'1'}],
  preview:[{opacity:.55,translate:'0 4px'},{opacity:1,translate:'0'}],
};
const pulse=[{scale:'.86'},{scale:'1.13',offset:.46},{scale:'1'}];
export function accent(key,target){
  if(!target?.isConnected||document.hidden||!motionAllowed()||target.closest('[hidden]'))return;
  const duration=key==='error'?270:key==='finish'?530:360;
  const glyph=target.querySelector('svg')||target;
  const path=glyph.querySelector('[stroke-dasharray],path');
  if(path&&['finish','match','ready','save'].includes(key)){
    animateOnce(path,[{strokeDasharray:'42 42',strokeDashoffset:'42'},{strokeDasharray:'42 42',strokeDashoffset:'0'}],
      {duration:duration*.8});
  }
  const frames=beats[key]||pulse;
  const color=palette[key];
  animateOnce(glyph,color?frames.map((frame,i)=>i===1?{...frame,color}:frame):frames,
    {duration,easing:key==='error'?'ease-out':spring});
}

export function cue(key,target){
  if(!key)return;
  if(target)accent(key,target);
  // The unprivileged online sidebar can only forward recognized event names.
  if(globalThis.yingxuOnline){
    globalThis.yingxuOnline.cue?.(key).catch(()=>{});
  }else{
    void sounds.play(key);
  }
}

export function mountFeedback(api){
  const controller=new AbortController(),{signal}=controller;
  const unsubscribe=api.onOnlineCue?.(key=>sounds.play(key));
  const ready=()=>document.documentElement.dataset.desktopBoot==='ready'&&!document.hidden&&
    document.documentElement.dataset.nativeHidden!=='true';
  // Warm on the first gesture only. Muted sessions open no AudioContext.
  const warm=()=>sounds.warm();
  for(const type of ['pointerdown','keydown'])
    document.addEventListener(type,warm,{once:true,capture:true,passive:true,signal});
  document.addEventListener('change',event=>{
    const node=event.target;
    if(!ready()||node.disabled||node.closest('#sound-settings')||node.closest('[inert]'))return;
    if(node.matches('input[type=checkbox]')){
      cue(node.matches('[role=switch]')?(node.checked?'enable':'disable'):'select');
    }else if(node.matches('select'))cue('select');
  },{signal});
  document.addEventListener('toggle',event=>{
    const node=event.target;
    if(!ready()||!node.matches('dialog,details')||node.matches('#preview-dialog,#history-dialog'))return;
    if(node.matches('details')&&!node.contains(document.activeElement))return;
    cue(node.open?'open':'close');
  },{capture:true,signal});
  window.addEventListener('pagehide',()=>{
    controller.abort();unsubscribe?.();sounds.destroy();
  },{once:true});
}
