// Small, interruptible transitions shared by the workspace and the online window.
// No frame loop runs between user gestures. The native buttons retain their text,
// focus, shortcut and click handlers, including buttons drawn by the glass renderer.
const media=globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
export const motionAllowed=()=>document.documentElement.dataset.reduced!=='true'&&!media?.matches;
const easing='cubic-bezier(.2,.8,.24,1)';
const running=new Set(),byNode=new WeakMap(),pending=new WeakSet(),timers=new WeakMap();

export function animateOnce(node,frames,options={}){
  if(document.hidden||!node?.isConnected||!node.animate||!motionAllowed()||document.documentElement.dataset.nativeHidden==='true')return;
  byNode.get(node)?.cancel();
  const a=node.animate(frames,{duration:225,easing,...options});
  byNode.set(node,a);running.add(a);
  const done=()=>{running.delete(a);if(byNode.get(node)===a)byNode.delete(node);};
  a.finished.then(done,done);
  return a;
}
export function reveal(node,dx=0){
  return animateOnce(node,[{opacity:.4,translate:dx+'px '+(dx?0:6)+'px'},{opacity:1,translate:'0 0'}]);
}

// Animate only the first, visible rows following an explicit filter or page
// change. Virtual scroll and progress updates must never restart this effect.
export function revealRows(host,selector,dx=0){
  if(document.hidden||!motionAllowed()||!host.isConnected||host.closest('[hidden]'))return;
  // Batch reads before starting animations to avoid forcing layout per row.
  const limit=host.getBoundingClientRect(),visible=[];
  for(const row of host.querySelectorAll(selector)){
    const rect=row.getBoundingClientRect();
    if(rect.top>limit.bottom)break;
    if(!rect.height||rect.bottom<limit.top)continue;
    visible.push(row);
    if(visible.length===7)break;
  }
  visible.forEach((row,index)=>animateOnce(row,
    [{opacity:.5,translate:dx+'px '+(dx?0:6)+'px'},{opacity:1,translate:'0 0'}],
    {delay:index*20,duration:235,fill:'backwards'}));
}

function transient(node,key,value,time){
  const active=timers.get(node)||{};
  timers.set(node,active);
  clearTimeout(active[key]);
  node.dataset[key]=value;
  active[key]=setTimeout(()=>{delete node.dataset[key];delete active[key];},time);
}
export function invalid(node,message){
  node.setAttribute('aria-invalid','true');
  if(message)node.setAttribute('aria-errormessage',message.id);
  const reset=()=>{node.removeAttribute('aria-invalid');node.removeAttribute('aria-errormessage');};
  node.addEventListener('input',reset,{once:true});
  animateOnce(node.closest('.dl-field')||node,[{translate:'0'},{translate:'-4px'},{translate:'3px'},{translate:'-2px'},{translate:'0'}],{duration:260,easing:'ease-out'});
  node.focus({preventScroll:true});
}

// Bind visual feedback to the actual lifetime of an asynchronous action. The
// owning view keeps exclusive control of disabled, including late state changes.
export async function perform(control,work){
  if(!control)return work();
  if(pending.has(control))return;
  pending.add(control);
  const wasBusy=control.getAttribute('aria-busy');
  control.setAttribute('aria-busy','true');
  const delay=setTimeout(()=>{if(control.isConnected)control.dataset.waiting='true';},145);
  try{return await work();}
  catch(error){if(control.isConnected)transient(control,'failed','true',580);throw error;}
  finally{
    clearTimeout(delay);delete control.dataset.waiting;
    if(wasBusy===null)control.removeAttribute('aria-busy');else control.setAttribute('aria-busy',wasBusy);
    pending.delete(control);
  }
}
export function mountInteractions(){
  const root=document.documentElement;
  const abort=new AbortController(),{signal}=abort;
  const stop=()=>{for(const a of running)a.cancel();running.clear();};
  const preference=()=>{if(!motionAllowed()||root.dataset.nativeHidden==='true')stop();};
  const observer=new MutationObserver(preference);
  observer.observe(root,{attributes:true,attributeFilter:['data-reduced','data-native-hidden']});
  media?.addEventListener('change',preference,{signal});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();},{signal});
  window.addEventListener('pagehide',()=>{abort.abort();observer.disconnect();stop();},{once:true});
  root.dataset.interactions='ready';
  const find=event=>event.target.closest?.('button');
  const pulse=(button,event)=>{
    if(!button||button.disabled||button.closest('[inert]')||pending.has(button)||!motionAllowed())return;
    const box=button.getBoundingClientRect();
    if(!box.width||!box.height)return;
    const dx=event?event.clientX-box.left:box.width/2,dy=event?event.clientY-box.top:box.height/2;
    button.style.setProperty('--press-x',dx+'px');
    button.style.setProperty('--press-y',dy+'px');
    button.style.setProperty('--press-radius',Math.ceil(Math.hypot(Math.max(dx,box.width-dx),Math.max(dy,box.height-dy)))+'px');
    transient(button,'press',button.dataset.press==='a'?'b':'a',420);
  };
  document.addEventListener('pointerdown',event=>{
    if(event.button===0&&event.isPrimary)pulse(find(event),event);
  },{capture:true,passive:true,signal});
  document.addEventListener('click',event=>{
    const button=find(event);
    if(!button)return;
    if(pending.has(button)){event.stopImmediatePropagation();event.preventDefault();return;}
    if(event.detail===0)pulse(button);
  },{capture:true,signal});
  document.addEventListener('change',event=>{
    const box=event.target;
    if(!box.matches?.('input[type=checkbox]')||box.disabled||box.id==='motion-setting')return;
    animateOnce(box,[{scale:'1'},{scale:'.91',offset:.28},{scale:'1.06',offset:.7},{scale:'1'}],{duration:245});
  },{capture:true,signal});
  document.addEventListener('toggle',event=>{
    if(event.target.matches('details[open]')){
      const content=[...event.target.children].filter(child=>child.tagName!=='SUMMARY'&&!child.hidden);
      for(const child of content.slice(0,5))reveal(child);
    }
  },{capture:true,signal});
}
