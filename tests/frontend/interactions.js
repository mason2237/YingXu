// Loaded in an isolated desktop acceptance run, never shipped to the renderer.
globalThis.__interactionTests=null;
(async()=>{
  const {perform,animateOnce,revealRows}=await import(new URL('/js/components/interaction.js',location.href).href);
  const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const checks=[],check=(condition,label)=>{if(!condition)throw Error(label);checks.push(label);};
  const root=document.documentElement,original=root.dataset.reduced;
  const test=document.createElement('div'),button=document.createElement('button');
  Object.assign(test.style,{position:'fixed',left:'28px',top:'26px',width:'230px',height:'180px',overflow:'auto',zIndex:100});
  Object.assign(button.style,{width:'120px',height:'41px'});
  button.textContent='测试按钮';test.append(button);document.body.append(test);
  try{
    const rect=button.getBoundingClientRect(),x=rect.left+21,y=rect.top+11;
    button.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,isPrimary:true,pointerId:99,button:0,clientX:x,clientY:y}));
    button.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,isPrimary:true,pointerId:99,button:0,clientX:x,clientY:y}));
    const reduce=matchMedia('(prefers-reduced-motion: reduce)').matches||original==='true';
    if(!reduce){
      check(button.style.getPropertyValue('--press-x')==='21px'&&button.style.getPropertyValue('--press-y')==='11px','pointer_origin');
      button.click();
      check(button.style.getPropertyValue('--press-x')===rect.width/2+'px','keyboard_center');
    }
    let complete,count=0,blocked=0;
    button.addEventListener('click',()=>blocked++);
    const slow=perform(button,()=>new Promise(resolve=>{count++;complete=resolve;}));
    button.click();await perform(button,async()=>{count++;});
    check(count===1&&blocked===0&&button.getAttribute('aria-busy')==='true','single_submission');
    check(!button.dataset.waiting,'no_immediate_loader');
    await delay(190);
    check(button.dataset.waiting==='true','delayed_progress');
    button.disabled=true;complete(42);
    check(await slow===42&&button.disabled&&!button.dataset.waiting&&!button.hasAttribute('aria-busy'),'owner_disabled_preserved');
    button.disabled=false;
    try{await perform(button,async()=>{throw Error('fixture');});}catch(error){if(error.message!=='fixture')throw error;}
    check(button.dataset.failed==='true'&&!button.hasAttribute('aria-busy'),'failure_unlocked');
    check(await perform(button,async()=>7)===7,'retry_succeeds');
    for(let i=0;i<30;i++){
      const item=document.createElement('p');item.style.height='15px';item.textContent=String(i);test.append(item);
    }
    if(!reduce){
      revealRows(test,'p',18);
      const entries=test.getAnimations({subtree:true}).filter(a=>a.effect.target.tagName==='P');
      check(entries.length>0&&entries.length<=7,'only_first_visible_rows_animate');
      const first=animateOnce(button,[{opacity:.9},{opacity:1}],{duration:2000});
      const second=animateOnce(button,[{opacity:.95},{opacity:1}],{duration:2000});
      check(first.playState==='idle'&&second.playState!=='idle','superseded_motion_cancelled');
      root.dataset.reduced='true';await delay(30);
      check(second.playState==='idle'&&entries.every(a=>a.playState==='idle'),'in_flight_motion_stops');
    }else root.dataset.reduced='true';
    check(!animateOnce(button,[{opacity:.1},{opacity:.9}]),'reduced_prevents_new_motion');
    const lastPress=button.dataset.press;
    button.click();
    check(lastPress===button.dataset.press&&blocked===1,'reduced_click_still_works');
    globalThis.__interactionTests={passed:true,checks};
  }finally{test.remove();if(original==null)delete root.dataset.reduced;else root.dataset.reduced=original;}
})().catch(error=>{globalThis.__interactionTests={passed:false,error:String(error.stack||error)};});
