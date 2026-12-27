import {el} from './icons.js';
import {animateOnce,motionAllowed} from './interaction.js';
import {windowInactive} from '../visibility.js';

const active=node=>!!node?.isConnected&&!windowInactive()&&motionAllowed();
const light=()=>document.documentElement.dataset.effectsLevel==='light';
const smooth='cubic-bezier(.19,.78,.22,1)';
const cleanup=(a,fn)=>{if(a)a.finished.then(fn,fn);else fn();};

// Only a visual copy moves. The final name remains selectable, accessible
// and available immediately. Never delay I/O or the confirmation controls.
export function changeName(node,source,destination,delay=0) {
  if(!node||!destination)return;
  node.textContent=destination;
  if(!active(node)||!source||source===destination)return;
  const ghost=el('span','name-original',source),final=el('span','name-final',destination);
  ghost.setAttribute('aria-hidden','true');ghost.translate=final.translate=false;
  node.classList.add('name-transition');
  node.replaceChildren(final,ghost);
  const subtle=light(),options={duration:subtle?340:790,delay,fill:'backwards',easing:'linear'};
  animateOnce(ghost,[{opacity:1,translate:'0 0',offset:0},{opacity:1,translate:'0 0',offset:.20},
    {opacity:0,translate:subtle?'0 0':'0 -10px',offset:.54,easing:smooth},{opacity:0,translate:'0 -10px'}],
    {...options,fill:'both'});
  const a=animateOnce(final,[{opacity:0,translate:subtle?'0 0':'0 9px',offset:0},
    {opacity:0,translate:subtle?'0 0':'0 9px',offset:.29,easing:smooth},
    {opacity:1,translate:'0 0',offset:.74},{opacity:1,translate:'0 0'}],options);
  cleanup(a,()=>{
    ghost.getAnimations?.().forEach(effect=>effect.cancel());ghost.remove();
    if(node.contains(final)){node.replaceChildren(document.createTextNode(destination));node.classList.remove('name-transition');}
  });
}

export function revealRenames(list) {
  if(!active(list))return;
  const viewport=list.getBoundingClientRect();
  const rows=[...list.querySelectorAll('.history-item[data-tone=success]')].filter(row=>{
    const b=row.getBoundingClientRect();
    return b.height&&b.bottom>viewport.top&&b.top<viewport.bottom;
  }).slice(0,5);
  rows.forEach((row,i)=>{
    const original=row.querySelector('p'),result=row.querySelector('small');
    if(!result||!original||result.textContent==='→ '+original.textContent)return;
    changeName(result,'→ '+original.textContent,result.textContent,i*62);
    animateOnce(row.firstElementChild,[{opacity:.35,scale:'.84'},{opacity:1,scale:'1.13',offset:.68},{opacity:1,scale:'1'}],
      {duration:345,delay:light()?90:380+i*62,fill:'backwards',easing:smooth});
  });
}

const mark='<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><circle cx="20" cy="20" r="16" pathLength="100" stroke-width="2.4"/><path d="m12.4 20.2 5.1 5.1 10-10.7" pathLength="100" stroke-width="3.1"/></svg>';
export function completeDownload(icon,surface) {
  if(!active(icon)||!icon.getClientRects().length)return;
  const layer=el('span','complete-seal');
  layer.setAttribute('aria-hidden','true');layer.innerHTML=mark;
  icon.querySelector('.complete-seal')?.remove();
  icon.append(layer);icon.classList.add('sealing');
  const subtle=light();
  const duration=subtle?490:1250;
  const outline=layer.querySelector('circle'),check=layer.querySelector('path');
  for(const [shape,delay,len] of [[outline,0,subtle?135:455],[check,subtle?70:230,subtle?175:350]]){
    shape.style.strokeDasharray='100';
    animateOnce(shape,[{strokeDashoffset:'100'},{strokeDashoffset:'0'}],
      {duration:len,delay,fill:'backwards',easing:smooth});
  }
  if(!subtle){
    for(let i=0;i<6;i++){
      const ray=el('i'),angle=(i*60+15)*Math.PI/180;
      const position=r=>(Math.cos(angle)*r).toFixed(2)+'px '+(Math.sin(angle)*r).toFixed(2)+'px';
      layer.append(ray);
      animateOnce(ray,[{translate:position(13),scale:'.4',opacity:0},{translate:position(20),scale:'1',opacity:.98,offset:.32},
        {translate:position(i%2?29:34),scale:'0',opacity:0}],{duration:540,delay:340+i*12,fill:'both',easing:smooth});
    }
    if(surface)animateOnce(surface,[{boxShadow:'inset 0 0 0 0 transparent'},
      {boxShadow:'inset 0 0 0 1.5px var(--success), inset 0 0 38px #18ad901a',offset:.33},
      {boxShadow:'inset 0 0 0 0 transparent'}],{duration:1150,easing:'ease-out'});
  }
  const a=animateOnce(layer,[{opacity:0,scale:subtle?'1':'.8'},{opacity:1,scale:'1',offset:.12},
    {opacity:1,scale:'1',offset:.84},{opacity:0,scale:'1'}],{duration,easing:'linear'});
  cleanup(a,()=>{
    layer.querySelectorAll('*').forEach(node=>node.getAnimations?.().forEach(effect=>effect.cancel()));
    layer.remove();if(!icon.querySelector('.complete-seal'))icon.classList.remove('sealing');
  });
}
