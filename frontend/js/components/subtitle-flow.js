import {el,button,iconNode} from './icons.js';
import {mountSoundPanel} from './sound-panel.js';
import {cue,accent} from './feedback-cues.js';
import {revealRows} from './interaction.js';

const $=name=>document.getElementById('dl-'+name);
const labels={waiting:'等待视频下载',identify:'核对视频文件',search:'识别版本并找字幕',fetch:'下载字幕',
  verify:'校验字幕正文',pair:'配对写入中',retrying:'正在重试',canceling:'取消中',undoing:'正在撤销',
  matched:'已配字幕',failed:'字幕未完成',pending:'待处理',kept:'保留现状',undone:'已撤销配对',cancelled:'已取消配对'};
const stepOf={waiting:0,identify:1,search:2,fetch:3,verify:3,pair:3,retrying:3,canceling:3,undoing:3,
  failed:3,pending:3,matched:4,kept:4,undone:4,cancelled:1};
const stages=['视频落盘','识别版本','找字幕','校验配对'];
const lang={bilingual:'中英双语优先','zh-Hans':'简体中文','zh-Hant':'繁体中文',en:'英语'};
const join=parts=>parts.filter(Boolean).join(' · ');
export function noticeOf(b){
  if(!b)return '';
  if(b.state==='failed')return 'error';
  if(b.state!=='completed')return '';
  const f=b.subtitles;
  if(!f||f.stage==='matched')return 'finish';
  return f.stage==='failed'?'error':f.stage==='pending'?'review':'';
}
export function displayState(b){
  if(b.state!=='completed'||!b.subtitles)return b.state;
  const f=b.subtitles;
  return f.active||f.stage==='waiting'?'running':f.review?'failed':'completed';
}

export function subtitleFlow({call,run,refresh,choose,prompt,message,toast,getBatch}){
  const enabled=$('auto-subs'),language=$('sub-language'),autoScan=$('auto');
  const pending=$('pending'),groups=new Map(),expanded=new Set(),pages=new Map();
  const inFlight=new Set();
  let prefs=null,writing=0,jumpTo='',saving=Promise.resolve();
  const audio=mountSoundPanel(run(save));
  function sync(values){
    if(!values||writing)return;
    prefs=values;
    const changed=enabled.checked!==values.enabled;
    enabled.checked=values.enabled;language.value=values.language;language.disabled=!values.enabled;
    autoScan.checked=values.autoScan;audio.sync(values);
    if(changed)enabled.dispatchEvent(new Event('sync'));
  }
  function settings(){return {enabled:enabled.checked,language:language.value};}
  // Patch only the edited fields. Serialize rapid changes so a pending list
  // refresh or an earlier preference reply cannot undo the last gesture.
  function save(patch){
    writing++;
    const task=saving.then(()=>call('subtitlePrefs',patch));
    saving=task.then(values=>{prefs=values;},()=>{}).finally(()=>{writing--;sync(prefs);});
    return task;
  }
  for(const control of [enabled,language,autoScan])control.addEventListener('change',run(()=>{
    language.disabled=!enabled.checked;
    return save({...settings(),autoScan:autoScan.checked});
  }));
  function state(b){
    const f=b.subtitles;
    if(!f||b.state!=='completed')return '';
    return f.stage==='waiting'?'视频已下载':labels[f.stage];
  }
  function action(text,op,fn,icon,style='text-button'){
    const node=button(text,style,run(fn),icon);node.dataset.flowOp=op;return node;
  }
  async function perform(b,op,row,choice){
    if(inFlight.has(b.id))return;
    const last=getBatch(b.id);
    if(!last||last.subtitles.revision!==b.subtitles.revision)throw Error('字幕状态已更新，请核对当前选项。');
    inFlight.add(b.id);
    try{
      if(op==='undo'&&!await prompt('撤销本批配对','移除本批生成且内容未改变的 '+b.subtitles.undoable+' 份字幕。保留视频、原有字幕和后来编辑过的文件。','确认撤销'))return;
      const params={id:b.id,revision:b.subtitles.revision,action:op,row:row?.key,choice,confirmed:op==='undo'};
      let result=await call('subtitleAction',params);
      if(op==='online'){
        if(result?.replace){
          if(!await prompt('切换工作目录','查找「'+row.name+'」的字幕需要切换到视频所在目录。当前工作台未完成的审阅可能丢失。','切换并查找'))return;
          result=await call('subtitleAction',{...params,replace:result.replace});
        }
        if(!result?.opened)throw Error('工作目录已变化，请重新选择。');
        message('请在在线字幕窗口确认来源。下载通过校验后会回到同一条任务。');
      }
      await refresh();
    }finally{inFlight.delete(b.id);}
  }
  function retry(b){
    const again=action('仅重试字幕','retry',()=>perform(b,'retry'),'refresh','secondary');
    again.title='重新查找未配对的字幕，不会再次下载视频';return again;
  }
  function reviewRow(b,r,interactive){
    const item=el('section','sf-item'),top=el('div','sf-line'),label=el('strong','',r.identity||r.name);
    item.dataset.rowState=r.state;label.title=r.name;
    const status={matched:'已配对',kept:'已保留',pending:'待处理',failed:'失败',chosen:'校验中',undone:'已撤销'};
    top.append(label,el('small','sf-version',r.version||''),el('span','sf-status',status[r.state]||''));
    item.append(top,el('div','sf-filename',r.name));
    if(r.subtitle)item.append(el('div','sf-output',join([r.subtitle,r.cues&&r.cues+' 条对白',r.generated?'映序生成':'使用原字幕'])));
    if(r.why)item.append(el('div','sf-why',r.why));
    if(!interactive||!['pending','failed'].includes(r.state))return item;
    if(r.existing.length)item.append(el('div','sf-existing','已保留 '+r.existing.join('、')));
    if(r.options.length){
      const select=el('select'),options=el('div','sf-line sf-options');
      select.setAttribute('aria-label','为 '+r.name+' 选择候选字幕');
      if(r.options.length>1)select.add(new Option('请选择译本或版本（'+r.options.length+' 份）',''));
      for(const entry of r.options){
        const dir=entry.folder&&entry.folder!=='.'?entry.folder:'';
        const source=entry.kind==='cache'?'已验证暂存':entry.kind==='included'?'已下载':'同一分享';
        const desc=join([source,entry.language,dir===source?'':dir,entry.name,entry.why]);
        select.add(new Option(desc,entry.key));
      }
      const use=action(r.existing.length?'另存新字幕':'使用所选','choose',()=>perform(b,'choose',r,select.value),'check','secondary');
      const update=()=>{use.disabled=!select.value;select.title=select.selectedOptions[0]?.text||'';};
      update();select.onchange=update;options.append(select,use);item.append(options);
      if(r.total>r.options.length)item.append(el('small','','显示前 '+r.options.length+' 份，共 '+r.total+' 份。也可从本地选择文件。'));
    }
    const controls=el('div','sf-line sf-row-actions');
    controls.append(action('选择文件','manual',()=>perform(b,'manual',r),'folder'),
      action('在线查找','online',()=>perform(b,'online',r),'search'),
      action(r.existing.length?'保留原字幕':'暂不配对','keep',()=>perform(b,'keep',r),'check'));
    controls.lastChild.title='从待处理中移出，保留当前文件';
    item.append(controls);
    return item;
  }
  async function showRows(host,b,interactive){
    const key=(interactive?'todo:':'info:')+b.id;
    let offset=pages.get(key)||0;
    const read=()=>call('subtitleRows',{id:b.id,offset,pending:interactive});
    const stamp=String(b.subtitles.revision);
    host.dataset.revision=stamp;
    let page=await read();
    if(offset>=page.total&&offset){offset=Math.max(0,Math.ceil(page.total/12)-1)*12;pages.set(key,offset);page=await read();}
    if(!host.isConnected||host.dataset.revision!==stamp||String(page.revision)!==stamp)return;
    const content=document.createDocumentFragment();
    for(const row of page.rows)content.append(reviewRow(b,row,interactive));
    if(!page.rows.length)content.append(el('div','sf-why',b.subtitles.note||'还没有可查看的字幕明细。'));
    if(page.total>12){
      const nav=el('div','sf-line sf-paging');
      const go=to=>{pages.set(key,to);return showRows(host,b,interactive).then(()=>host.parentElement?.scrollIntoView({block:'start'}));};
      const prev=action('上一页','prev',()=>go(offset-12),'left'),next=action('下一页','next',()=>go(offset+12),'arrow');
      prev.disabled=!offset;next.disabled=offset+12>=page.total;
      nav.append(prev,el('small','',(1+offset)+'–'+(offset+page.rows.length)+' / '+page.total),next);content.append(nav);
    }
    host.replaceChildren(content);revealRows(host,'.sf-item',6);
  }
  function drawReview(batches,visible){
    // Leave an open review in place as its row runs, until it has a final result.
    const list=batches.filter(b=>b.state==='completed'&&(b.subtitles?.review||b.subtitles?.active&&groups.has(b.id)));
    const count=list.reduce((n,b)=>n+(b.subtitles.review||Number(groups.get(b.id)?.dataset.count)||0),0);
    if($('pending-count').textContent!==String(count))$('pending-count').textContent=count;
    $('pending-tab').classList.toggle('sf-counted',count>0);
    if(!visible)return;
    const ids=new Set(list.map(b=>b.id));
    for(const [id,group] of groups)if(!ids.has(id)){group.remove();groups.delete(id);}
    if(!list.length){
      if(!pending.firstChild){
        const empty=el('div','dl-empty dl-card sf-empty');
        empty.append(iconNode('check','sf-done'),el('h2','','没有待处理的字幕'),el('p','','需要核对版本、选择译本或重试时，任务会留在这里。'));
        pending.append(empty);
      }
      return;
    }
    pending.querySelector('.dl-empty')?.remove();
    for(const [index,b] of list.entries()){
      let group=groups.get(b.id);
      if(!group){group=el('article','sf-group dl-card');groups.set(b.id,group);}
      if(pending.children[index]!==group)pending.insertBefore(group,pending.children[index]||null);
      const f=b.subtitles;
      if(group.dataset.revision===String(f.revision))continue;
      group.dataset.revision=f.revision;
      const head=el('div','sf-line sf-group-head'),host=group.querySelector('.sf-rows')||el('div','sf-rows');
      if(f.active){
        const status=group.querySelector('.sf-group-head .sf-activity');
        if(status)status.textContent=f.note||labels[f.stage];
        host.inert=true;group.setAttribute('aria-busy','true');
        const cancel=group.querySelector('.sf-group-head button');
        if(cancel&&cancel.dataset.flowOp!=='cancel')cancel.replaceWith(action('取消配对','cancel',()=>perform(b,'cancel'),'x'));
        continue;
      }
      group.dataset.count=f.review;
      group.removeAttribute('aria-busy');
      host.inert=false;
      head.append(iconNode('pair'),el('strong','dl-grow',b.title),
        el('span','sf-activity',join([lang[f.language],f.matched+'/'+f.total+' 已配对',f.review+' 待处理'])),retry(b));
      if(host.parentElement)group.firstElementChild.replaceWith(head);
      else group.append(head,host);
      host.dataset.revision=String(f.revision);
      run(()=>showRows(host,b,true))();
    }
    if(jumpTo){
      const group=groups.get(jumpTo);jumpTo='';
      group?.scrollIntoView({block:'start'});group?.querySelector('select,button')?.focus({preventScroll:true});
    }
  }

  function strip(host,b){
    const f=b.subtitles;
    if(!f)return;
    if(host.dataset.revision===String(f.revision))return;
    const previous=host.dataset.stage;
    host.dataset.stage=f.stage;host.dataset.revision=f.revision;host.className='sf-strip';
    const line=el('div','sf-line sf-overview'),track=el('ol','sf-track'),buttons=el('div','sf-line sf-buttons');
    const phase=stepOf[f.stage]??0;
    const idle=['cancelled','undone'].includes(f.stage);
    if(!idle)for(const [index,text] of stages.entries()){
      const current=index===phase;
      const item=el('li',index<phase?'sf-finished':current?'sf-current':'');
      const marker=el('i');
      if(index<phase)marker.append(iconNode('check'));
      else if(current&&f.review)marker.append(iconNode('alert'));
      item.append(marker,el('span','',text));track.append(item);
    }
    const status=el('strong','sf-progress',idle?labels[f.stage]:f.stage==='waiting'?lang[f.language]:join([f.matched+'/'+f.total+' 已配对',f.review&&f.review+' 待处理']));
    line.append(track,status,buttons);
    if(f.active||f.stage==='waiting'){
      if(!['canceling','undoing'].includes(f.stage))buttons.append(action('取消配对','cancel',()=>perform(b,'cancel'),'x'));
    }else{
      if(f.review)buttons.append(action('查看待处理','review',()=>{jumpTo=b.id;choose('pending');},'checklist','secondary'));
      if(b.completed&&['failed','cancelled'].includes(f.stage))buttons.append(retry(b));
      if(f.undoable)buttons.append(action('撤销配对','undo',()=>perform(b,'undo'),'undo'));
    }
    const sub=el('div','sf-line sf-sub'),details=el('div','sf-rows sf-details'),sample=f.sample;
    const hint=el('span','dl-grow',f.note||(f.stage==='waiting'?'视频完整落盘后查找同一分享和已验证暂存。':
      join([sample?.identity,sample?.version,f.review?sample?.why:sample?.subtitle])||labels[f.stage]));
    hint.title=hint.textContent;
    sub.append(hint);
    host.replaceChildren(line,sub);
    if(previous&&previous!==f.stage&&!idle){
      const step=track.querySelector('.sf-current i')||track.lastElementChild?.firstElementChild;
      accent(f.stage==='matched'?'match':f.review?'review':'select',step);
      if(stepOf[previous]!==phase)accent('preview',status);
    }
    if(!f.active&&sample){
      const toggle=action('配对明细','details',()=>{if(!expanded.delete(b.id))expanded.add(b.id);return syncDetails();},'chevron');
      async function syncDetails(){
        details.hidden=!expanded.has(b.id);toggle.setAttribute('aria-expanded',String(!details.hidden));
        if(!details.hidden)await showRows(details,b,false);
      }
      sub.append(toggle);host.append(details);run(syncDetails)();
    }
  }
  async function notice(b){
    const type=noticeOf(b);
    if(!type||!await call('claimNotice',{id:b.id,type}))return false;
    const ok=type==='finish',paired=b.subtitles&&b.state==='completed';
    const label=type==='review'?'字幕待处理':ok?(paired?'已配好 '+b.subtitles.matched+' 份字幕':'下载完成'):(paired?'字幕未完成，可单独重试':'下载未完成');
    toast(label+' · '+b.title,{tone:ok?'success':type==='review'?'info':'error',cue:type});
    return ok;
  }
  return {settings,sync,strip,drawReview,state,notice,confirm:()=>cue('confirm',$('dialog-title'))};
}
