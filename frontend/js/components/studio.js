const $=id=>document.getElementById(id);
import {motionAllowed,animateOnce,reveal,mountInteractions} from './interaction.js';
export {motionAllowed,reveal as enter} from './interaction.js';
const easing='cubic-bezier(.2,.8,.2,1)';
function modeSwitch(){
  const nav=document.querySelector('.mode-switch');
  const pill=document.createElement('i');pill.setAttribute('aria-hidden','true');nav.prepend(pill);
  const place=()=>{
    const active=nav.querySelector('[aria-pressed=true]');
    if(!active)return;
    pill.style.width=active.offsetWidth+'px';
    pill.style.transform='translateX('+active.offsetLeft+'px)';
  };
  new MutationObserver(place).observe(nav,{subtree:true,attributes:true,attributeFilter:['aria-pressed']});
  const resize=new ResizeObserver(place);
  for(const b of nav.querySelectorAll('button'))resize.observe(b);
  place();
}
function artwork(){
  const art=document.querySelector('.studio-art'),field=$('empty-state');
  const ticks=[];
  for(let x=10;x<=490;x+=6){
    const v=2+Math.pow(Math.sin(x/13),2)*Math.pow(Math.sin(x/7),2)*35+Math.sin(x/23)**2*10;
    ticks.push('M'+x+' '+(104-v)+'v'+2*v);
  }
  art.querySelector('.art-wave').setAttribute('d',ticks.join(' '));
  let frame=0,x=0,y=0;
  function paint(){
    frame=0;
    art.style.setProperty('--dx',x*10+'px');art.style.setProperty('--dy',y*7+'px');
    art.style.setProperty('--tilt',x*3+'deg');art.style.setProperty('--scrub',x*112+'px');
    const cue=art.querySelectorAll('.art-cues rect');
    for(const rect of cue){
      const offset=250+x*112-Number(rect.getAttribute('x'));
      rect.classList.toggle('active',offset>=0&&offset<=Number(rect.getAttribute('width')));
    }
  }
  function reset(){x=y=0;cancelAnimationFrame(frame);paint();}
  field.addEventListener('pointermove',event=>{
    if(document.body.dataset.welcome!=='true'||!motionAllowed())return;
    const bounds=art.getBoundingClientRect();
    x=Math.max(-1,Math.min(1,(event.clientX-bounds.left-bounds.width/2)/(bounds.width*.36)));
    y=Math.max(-1,Math.min(1,(event.clientY-bounds.top-bounds.height/2)/bounds.height));
    if(!frame)frame=requestAnimationFrame(paint);
  },{passive:true});
  field.addEventListener('pointerleave',reset);
  new MutationObserver(reset).observe(document.documentElement,{attributes:true,attributeFilter:['data-reduced']});
  reset();
}
export function mountStudio(){
  mountInteractions();modeSwitch();artwork();
  const drop=document.createElement('div');
  drop.id='studio-drop';document.body.append(drop);
  document.addEventListener('keydown',event=>{
    if(event.isComposing||event.repeat||!event.ctrlKey||event.altKey||event.shiftKey||document.querySelector('dialog[open]'))return;
    if(event.key==='1'||event.key==='2'){event.preventDefault();$(event.key==='1'?'mode-local':'mode-download').click();}
  });
  $('empty-action').title='选择文件夹  Ctrl+O';
  $('mode-local').title='字幕工作台  Ctrl+1';$('mode-download').title='下载中心  Ctrl+2';
  const selection=$('dl-selection');
  let last='';
  new MutationObserver(()=>{
    if(selection.textContent!==last&&!$('dl-picker').hidden&&last&&motionAllowed()){
      animateOnce(selection,[{color:'var(--blue)',transform:'translateY(-2px)'},{color:'var(--ink)',transform:'none'}],{duration:360,easing});
    }
    last=selection.textContent;
  }).observe(selection,{childList:true});
}

// Animate only displaced, visible cards. Regular speed samples leave layout alone.
export function queueTransition(queue){
  if(queue.hidden||!queue.clientHeight||!motionAllowed())return null;
  const bounds=queue.getBoundingClientRect(),before=new Map();
  for(const row of queue.children){
    const box=row.getBoundingClientRect();
    if(box.top>bounds.bottom)break;
    if(box.bottom>=bounds.top)before.set(row,box.top);
  }
  return ()=>{
    const moves=[];
    for(const row of queue.children){
      const box=row.getBoundingClientRect();
      if(box.top>bounds.bottom)break;
      if(box.bottom<bounds.top)continue;
      if(!before.has(row))moves.push(()=>reveal(row));
      else{
        const delta=before.get(row)-box.top;
        if(Math.abs(delta)>1)moves.push(()=>animateOnce(row,[{translate:'0 '+delta+'px'},{translate:'0 0'}],{duration:290,easing}));
      }
    }
    moves.forEach(move=>move());
  };
}
