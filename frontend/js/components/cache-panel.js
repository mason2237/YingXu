import {button,el,iconNode} from './icons.js';
import {cue} from './feedback-cues.js';
import {bytes} from './transfer-selection.js';
import {motionAllowed,enter} from './studio.js';
import {perform,revealRows} from './interaction.js';

const kinds=[
  ['subtitles','字幕暂存','brand','已导入的副本，保留待导入和仍被引用的字幕'],
  ['speech','音频分析','wave','下次音频校准时会重新分析'],
  ['torrent','种子元数据','seed','保留选文件和续传所需的种子'],
  ['web','界面资源','globe','仅清理页面缓存，保留登录状态和偏好']
];
const $=id=>document.getElementById('cache-'+id);

async function host(action,params={}){
  const reply=await globalThis.yingxuHost.transfers.call(action,params);
  if(!reply.ok)throw Error(reply.message);
  return reply.data;
}

export function mountCache(adapter){
  const panel=$('panel'),items=new Map();
  const trigger=button('缓存','text-button',()=>open(),'disk');
  trigger.id='cache-button';trigger.title='管理缓存  Ctrl+Shift+Delete';
  trigger.setAttribute('aria-haspopup','dialog');
  document.getElementById('history-button').before(trigger);
  const notify=()=>document.dispatchEvent(new Event('yingxu:overlay'));
  let localTicket,working=false,confirming=false,epoch=0,number=0,frame,only=null,returnTo;
  function status(text,error=false){
    $('result').textContent=text;
    $('result').classList.toggle('dl-danger',error);
  }
  async function folder(kind,control){
    try{await perform(control,()=>host('cacheOpen',{kind}));}
    catch(e){status(e.message,true);}
  }
  for(const [kind,name,symbol,desc] of kinds){
    const row=el('div','cache-row'),label=el('label'),input=el('input');
    row.classList.add('arc-'+kind);
    input.id='cache-'+kind;input.type='checkbox';input.disabled=true;
    input.addEventListener('change',()=>{status('');update();});
    const copy=el('span','cache-copy'),amount=el('span','cache-amount'),detail=el('small','',desc);
    copy.append(el('strong','',name),detail);
    label.append(input,iconNode(symbol,'cache-icon'),copy,amount);
    const reveal=button('','icon-button',e=>folder(kind,e.currentTarget),'folder');
    reveal.title='打开'+name+'目录';reveal.setAttribute('aria-label',reveal.title);
    row.append(label,reveal);$('list').append(row);
    items.set(kind,{kind,input,amount,name,desc,detail});
  }
  function display(value){
    cancelAnimationFrame(frame);
    const start=performance.now(),from=number;
    const draw=now=>{
      const t=motionAllowed()?Math.min(1,Math.max(0,(now-start)/310)):1;
      number=Math.round(from+(value-from)*(1-(1-t)**3));
      $('size').textContent=bytes(number);
      if(t<1&&number!==value)frame=requestAnimationFrame(draw);
    };
    draw(start);
  }
  const selected=()=>[...items.values()].filter(x=>x.input.checked);
  function update(){
    const all=[...items.values()],chosen=selected();
    const sum=field=>all.reduce((n,x)=>n+(x.stats?.[field]||0),0);
    const total=sum('total'),safe=sum('available'),size=chosen.reduce((n,x)=>n+x.stats.available,0);
    const protectedSize=total-safe;
    $('total').textContent=(all.some(x=>!x.stats)?'已统计 ':'共 ')+bytes(total)+(protectedSize?'  ·  受保护 '+bytes(protectedSize):'');
    let offset=0;
    for(const x of all){
      const arc=panel.querySelector('circle.arc-'+x.kind);
      const share=total&&x.input.checked?x.stats.available*100/total:0;
      arc.style.strokeDashoffset=String(-offset);
      arc.style.strokeDasharray=share+' 100';
      offset+=share;
    }
    $('percent').textContent=(size&&offset<1?'<1':Math.round(offset))+'%';
    $('legend').textContent=confirming?'本次预计释放':'预计可释放';
    display(size);
    $('clear').disabled=working||!chosen.length;
    $('all').disabled=working||!safe;
    $('all').textContent=safe&&safe===size?'取消全选':'全选';
    $('refresh').disabled=working||confirming;
    $('back').disabled=working;
    $('close').disabled=confirming&&working;
    for(const x of all)x.input.disabled=working||!x.stats?.available;
    panel.setAttribute('aria-busy',String(working));
    panel.dataset.step=confirming?'confirm':'select';
    $('options').hidden=confirming;$('review').hidden=!confirming;
    $('back').hidden=!confirming;$('open').hidden=confirming;
    const label=confirming?(working?'清理中…':'确认清除'):'清除缓存';
    if($('clear').textContent!==label||!$('clear').firstElementChild)$('clear').replaceChildren(iconNode('trash'),document.createTextNode(label));
    if(confirming)$('chosen').textContent=chosen.map(x=>x.name+' '+bytes(x.stats.available)).join('、');
  }
  async function inspect(message='',warn=false){
    const token=++epoch;
    working=true;confirming=false;
    for(const x of items.values()){
      x.stats=null;x.input.checked=false;x.amount.textContent='—';x.detail.textContent=x.desc;
    }
    update();status('正在统计缓存…');
    const [python,torrent,web]=await Promise.allSettled([
      adapter.request('cache.inspect'),host('torrentInspect'),host('webInspect')
    ]);
    if(token!==epoch||!panel.open)return;
    localTicket=python.value?.ticket;
    let errors=false,available=false;
    for(const x of items.values()){
      const result=x.kind==='torrent'?torrent:x.kind==='web'?web:python;
      x.stats=result===python?python.value?.[x.kind]:result.value;
      if(!x.stats){
        x.amount.textContent='待刷新';x.detail.textContent=result.reason?.message||'暂时无法统计';
        errors=true;continue;
      }
      const {total,available:free}=x.stats;
      x.amount.textContent=free?bytes(free):total?'受保护':'0 B';
      if(total>free)x.detail.textContent='已保留 '+bytes(total-free)+' · '+(x.kind==='torrent'?'任务占用或无法核验':'用于导入、审阅或恢复');
      x.input.checked=free>0&&(!only||only===x.kind);
      available||=free>0;
    }
    working=false;update();
    status(message||(errors?'部分项目暂不可用，请稍后刷新。':only&&!items.get(only).input.checked?'音频分析缓存为空。':available?'':'当前没有可清理的缓存。'),warn||(!message&&errors));
  }
  async function commit(){
    if(working||!selected().length)return;
    if(!confirming){
      confirming=true;update();status('');enter($('review'));cue('confirm');$('back').focus();return;
    }
    working=true;update();status('正在重新核对文件…');
    const tasks=[],params={acknowledged:true,ticket:localTicket,
      speech:$('speech').checked,subtitles:$('subtitles').checked};
    if(params.speech||params.subtitles)tasks.push(adapter.request('cache.clear',params));
    for(const kind of ['torrent','web']){
      const x=items.get(kind);
      if(x.input.checked)tasks.push(host(kind+'Clear',{ticket:x.stats.ticket,acknowledged:true}));
    }
    const results=await Promise.allSettled(tasks);
    let freed=0,skipped=0,failed='';
    for(const result of results){
      if(result.status==='rejected')failed||=result.reason?.message||'部分项目未完成';
      else{freed+=result.value.released;skipped+=result.value.skipped;}
    }
    const text='已清理 '+bytes(freed)+(skipped?'，跳过 '+skipped+' 项':'')+(failed?'。'+failed:'');
    await inspect(text,!!failed);
    enter($('result'));cue(failed?'error':'save');$('close').focus();
  }
  function back(){confirming=false;update();enter($('options'));$('clear').focus();}
  function open(focus=null){
    if(panel.open||(!focus&&document.querySelector('dialog[open]'))||working)return;
    only=focus;
    returnTo=document.activeElement;
    const target=focus||(document.body.dataset.page==='downloads'?'torrent':'subtitles');
    const inbox=target==='subtitles'&&document.getElementById('subtitle-inbox');
    const browse=inbox&&!inbox.disabled&&!inbox.hidden;
    $('open').replaceChildren(iconNode(browse?'inbox':'folder'),document.createTextNode(browse?'查看已下载字幕':'打开缓存目录'));
    $('open').title=browse?'按片名和集号查看下载暂存':'打开'+items.get(target).name+'目录';
    $('open').onclick=browse?()=>{panel.close();inbox.click();}:()=>folder(target,$('open'));
    panel.showModal();notify();$('close').focus();inspect();
    revealRows($('list'),'.cache-row');
  }
  $('close').onclick=()=>{if(!(confirming&&working))panel.close();};
  $('refresh').onclick=()=>perform($('refresh'),()=>inspect());
  $('all').onclick=()=>{
    const on=[...items.values()].some(x=>!x.input.disabled&&!x.input.checked);
    for(const x of items.values())x.input.checked=on&&!x.input.disabled;
    status('');update();
  };
  $('clear').onclick=event=>{
    // A double click on the first step must not also confirm a deletion.
    if(confirming&&event.detail>1)return;
    return perform($('clear'),commit);
  };
  $('back').replaceChildren(iconNode('left'),document.createTextNode('返回选择'));
  $('back').onclick=back;
  panel.addEventListener('cancel',event=>{
    if(confirming){event.preventDefault();if(!working)back();}
  });
  panel.addEventListener('close',()=>{
    epoch++;working=false;cancelAnimationFrame(frame);notify();
    if(returnTo?.isConnected&&returnTo!==document.body)returnTo.focus();else trigger.focus();
  });
  document.addEventListener('keydown',e=>{
    if(e.ctrlKey&&e.shiftKey&&e.key==='Delete'&&!e.isComposing){e.preventDefault();open();}
  });
  trigger.addEventListener('yingxu:speech-cache',()=>open('speech'));
}
