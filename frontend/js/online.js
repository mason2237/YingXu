import {cue} from './components/feedback-cues.js';
import {icons,button,iconNode,el} from './components/icons.js';
import {mountInteractions,invalid,perform,reveal,revealRows} from './components/interaction.js';
import {SubtitleQuality} from './components/subtitle-quality.js';
const api=globalThis.yingxuOnline,$=id=>document.getElementById(id);
const expandedQuality=new Set(),qualityOffsets=new Map();
const qualityPanel=new SubtitleQuality(async(action,params)=>{
  const result=await call(action,params);
  if(action!=='online.quality')return result;
  for(let attempt=0;attempt<100;attempt++){
    await new Promise(resolve=>setTimeout(resolve,250));
    const status=await call('online.qualityResult',{artifactId:params.artifactId,jobId:result.jobId});
    if(status.status==='completed')return status.report;
    if(status.status!=='running')throw Error(status.message||'字幕检查未完成');
  }throw Error('检查超时，请稍后重新检查');
},cue);
const labels = {
  queued: '等待查找', searching: '正在查找…', awaiting_user: '请在右侧浏览网站结果或完成验证',
  candidates_ready: '选择一条结果下载', selected: '已选择字幕', capturing: '正在读取右侧页面…',
  downloading: '正在下载或等待网站操作…', verifying: '正在检查字幕', preparing: '正在解压字幕',
  review_ready: '下载完成，可匹配字幕', no_results: '没有找到结果', failed: '查找未完成',
  cancelled: '已取消，可以重新查找', interrupted: '任务中断，可以重试'
};
const searchPhases = ['searching', 'capturing', 'awaiting_user'];
const downloadPhases = ['downloading', 'verifying', 'preparing'];
const motionPreference=matchMedia('(prefers-reduced-motion: reduce)');
let appearance={};
function applyAppearance(state){
  appearance=state;
  document.documentElement.dataset.theme=state.resolvedTheme;
  document.documentElement.dataset.reduced=String(state.reducedMotion||motionPreference.matches);
}
icons();
mountInteractions();
motionPreference.addEventListener('change',()=>applyAppearance(appearance));

let tasks=[],selected=null,offset=0,total=0,candidateOffset=0,downloadOffset=0,downloadRows=[];
let busy=false,refreshing=null,refreshQueued=false,downloadBusy=false,changingLanguage=false;
let candidateTicket=0,downloadTicket=0,taskSignature='',candidateSignature='',downloadSignature='';
let stopped=new Set(),sourceLanguage='';
let verification=null,rechecking=null;
const continueHint='现在可以继续了，请再点一次「查找字幕」。';
const drafts=new Map();
const currentTask=()=>tasks.find(t=>t.taskId===selected);
const providerToggle=$('provider-toggle');
const taskSelection=$('tasks');
const optionSources=[...$('provider').options].map(o=>o.value);
function backup(){
  const source=$('provider').value,start=optionSources.indexOf(source);
  for(let i=1;i<optionSources.length;i++){
    const next=optionSources[(start+i)%optionSources.length];
    if(!stopped.has(next))return next;
  }
}
function notice(message,tone=''){
  const target=$('notice');
  target.dataset.resumeNotice=String(message===continueHint);
  if(target.textContent===message && target.dataset.tone===tone)return;
  target.textContent=message;target.dataset.tone=tone;target.scrollTop=0;
  if(tone)reveal(target,4);
  if(tone==='error')cue('error');
}
function errorMessage(error) {
  return String(error.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}
async function call(action,params={}){
  try{
    const result=await api.request(action,params);
    const field=Array.isArray(result?.tasks)?'tasks':Array.isArray(result?.rows)?'rows':null;
    if(field){
      let next=result.nextOffset;
      const end=(params.offset||0)+(params.limit||20);
      while(next!=null&&next<end){
        const page=await api.request(action,{...params,offset:next,limit:end-next});
        result[field].push(...page[field]);
        if(page.nextOffset!=null&&page.nextOffset<=next)throw Error('分页未能继续');
        next=page.nextOffset;
      }
    }
    return result;
  }catch(error){notice(errorMessage(error),'error');throw error;}
}
function label(node,name,text){
  if(node.textContent===text&&node.dataset.glyph===name)return;
  node.replaceChildren(iconNode(name),document.createTextNode(text));node.dataset.glyph=name;
}
function saveInput(){
  if(!selected)return;
  const query=$('query').value,provider=$('provider').value;
  drafts.set(selected,{query,provider});
  if(drafts.size>64)drafts.delete(drafts.keys().next().value);
}
function loadInput(){
  const value=drafts.get(selected)||currentTask();
  if($('query').value!==(value?.query||''))$('query').value=value?.query||'';
  $('provider').value=value?.provider||'zimuku';
  $('query').removeAttribute('aria-invalid');$('query').removeAttribute('aria-errormessage');
}
function sync(){
  const task=currentTask(),phase=task?.phase;
  const searching=['searching','capturing'].includes(phase);
  const downloading=downloadPhases.includes(phase);
  const checking=downloading&&!!rechecking;
  const blocked=busy||downloadBusy||searching||downloading;
  const paused=stopped.has($('provider').value);
  const ready=phase==='review_ready';
  const pending=searching||downloading;
  $('query').disabled=$('provider').disabled=!task||blocked;
  $('erase-query').hidden=!task||blocked||!$('query').value;
  $('search').disabled=!task||blocked||ready||paused||changingLanguage;
  $('search').title=paused?'当前来源已暂停，请恢复或切换来源':ready?'已下载，在左侧匹配到当前视频':'查找字幕  Enter';
  const resume=phase==='awaiting_user'&&task.query===$('query').value.trim()&&task.provider===$('provider').value;
  if(verification&&(verification.taskId!==selected||(!resume&&!searching&&!busy)||paused))verification=null;
  const verifying=resume&&!!verification;
  const remind=verifying&&verification.state==='ready'&&!$('search').disabled;
  const search=$('search');
  if(remind){
    if(!search.hasAttribute('data-continue')){
      search.setAttribute('data-continue','');
      notice(continueHint,'success');
      cue('review',search);
    }
    search.title=continueHint;
  }else if(search.hasAttribute('data-continue')){
    search.removeAttribute('data-continue');
    if($('notice').dataset.resumeNotice==='true')notice(resume?task.reason:'核对片名和来源后，点击「查找字幕」。');
  }
  label(search,'search',searching?'正在查找':resume&&!verifying?'继续查找':'查找字幕');
  $('cancel').hidden=!task||(!downloading&&!searchPhases.includes(phase));
  $('cancel').disabled=busy;
  label($('cancel'),'x',checking?'取消检查':downloading?'取消下载':'取消查找');
  providerToggle.disabled=busy||downloadBusy||downloading;
  providerToggle.setAttribute('aria-pressed',String(paused));
  label(providerToggle,paused?'play':'pause',paused?'恢复来源':'暂停来源');
  $('language').disabled=busy||changingLanguage||pending||downloadBusy;
  $('task-list').hidden=!tasks.length;
  taskSelection.disabled=busy||pending;
  const status=$('source-status');
  status.dataset.state=pending?'busy':paused?'paused':ready||remind?'ready':'idle';
  status.textContent=searching?'正在查找':checking?'正在检查缓存':downloading?'下载中':!task?'下载暂存':paused?'来源已暂停':ready?'可以匹配':remind?'请再点一次查找字幕':phase==='awaiting_user'?'等待操作':'已选视频';
  $('phase').dataset.state=pending?'busy':task?.providerStopped?'paused':ready?'ready':'idle';
  $('phase').textContent=remind?'点击上方「查找字幕」继续':checking?'正在本地检查和解压字幕…':task?(labels[phase]||phase):'从字幕工作台选择视频后即可查找。';
  $('result-title').textContent=task?'推荐结果':'查找任务';
  $('browser-title').textContent=ready?'字幕已暂存':!task?'管理已下载的字幕':paused?'当前来源已暂停':'准备查找字幕';
  $('browser-text').textContent=ready||!task?'在左侧选择已下载的字幕，点击匹配后回到工作台核对。':
    paused?'在上方恢复这个来源，或选择其他字幕来源。':'核对片名和来源，点击「查找字幕」后在这里浏览网站。';
  $('use-page').hidden=!['awaiting_user','no_results','candidates_ready','selected'].includes(phase);
  $('use-page').disabled=blocked||Boolean(task?.providerStopped);
  $('try-backup').hidden=!task||ready||(!['failed','awaiting_user','no_results','interrupted'].includes(phase)&&!paused);
  $('try-backup').disabled=blocked||ready||!task||!backup();
  $('try-backup').title=backup()?'切换到下一个可用的来源查找':'所有其他来源都已暂停';
  $('previous').hidden=$('next').hidden=total<=12;
  $('previous').disabled=busy||pending||!offset;
  $('next').disabled=busy||pending||offset+tasks.length>=total;
  $('download-selected').hidden=total<2||!tasks.some(value=>value.phase==='selected');
  $('download-selected').disabled=blocked;
  $('resume-queue').disabled=blocked;
  $('import-ready').disabled=blocked;
  for(const control of $('candidates').querySelectorAll('.candidate button')){
    control.disabled=blocked||ready||Boolean(task?.providerStopped)||(phase==='cancelled'&&!control.dataset.retry);
  }
  for(const control of $('downloads').querySelectorAll('[data-command]'))control.disabled=busy||downloadBusy||pending;
}
async function run(control,action,params,message='',success=''){
  if(busy)return;
  if(['online.start','online.cancel','online.usePage','online.provider'].includes(action))verification=null;
  busy=true;sync();
  if(message)notice(message);
  try{
    await perform(control,async()=>{
      const result=await call(action,params);
      const sound={'online.start':'scan','online.download':'enqueue','online.resumeQueue':'resume',
        'online.retryDownload':'resume','online.select':'select'}[action];
      if(sound)cue(sound,control);
      if(action==='online.retryDownload'&&params.cacheOnly)rechecking=params.artifactId;
      if(action==='online.start'&&result.taskId){
        drafts.delete(params.taskId);selected=result.taskId;candidateOffset=0;
      }
      if(success)notice(success,'success');
      await refresh();
    });
  }catch(error){notice(errorMessage(error),'error');}
  finally{busy=false;sync();}
}
async function candidates(page=candidateOffset){
  const taskId=selected;
  if(!taskId)return;
  const ticket=++candidateTicket;
  const result=await call('online.candidates',{taskId,offset:page,limit:4});
  if(ticket!==candidateTicket||taskId!==selected)return;
  if(!result.rows.length&&page)return candidates(Math.max(0,page-4));
  const task=currentTask();
  const signature=JSON.stringify([taskId,task.phase,task.selectedCandidateId,total,page,result.total,result.rows,!!verification]);
  if(signature===candidateSignature)return;
  const direction=page===candidateOffset?0:page>candidateOffset?9:-9;
  candidateOffset=page;candidateSignature=signature;
  const fragment=document.createDocumentFragment();
  for(const row of result.rows){
    const card=el('article','candidate');
    const chosen=task.selectedCandidateId===row.candidateId;
    const retry=chosen&&['interrupted','cancelled'].includes(task.phase);
    card.dataset.selected=String(chosen);
    card.append(el('p','',row.release||row.title),el('small','',[row.language,...row.reasons,...row.warnings].filter(Boolean).join(' · ')));
    const download=button(retry?'重新下载':'下载字幕','primary',e=>run(e.currentTarget,'online.download',
      {taskIds:[taskId],candidateId:row.candidateId,acknowledged:true},'正在准备下载…'),'transfer');
    if(retry)download.dataset.retry='true';
    const detail=button('网站详情','',e=>run(e.currentTarget,'online.openCandidate',{taskId,candidateId:row.candidateId}),'globe');
    card.append(download,detail);
    if(total>1){
      const choose=button(chosen?'已选':'选入批量','',e=>run(e.currentTarget,'online.select',{taskId,candidateId:row.candidateId}),chosen?'check':'pair');
      choose.setAttribute('aria-pressed',String(chosen));card.append(choose);
    }
    fragment.append(card);
  }
  if(!result.rows.length&&task.phase==='awaiting_user'&&!verification){
    fragment.append(el('p','note','在右侧打开要下载的字幕详情页，再点击下方按钮。'));
  }
  $('candidates').replaceChildren(fragment);
  $('candidate-prev').disabled=!page;
  $('candidate-next').disabled=page+result.rows.length>=result.total;
  $('candidate-prev').parentElement.hidden=!page&&result.total<=4;
  $('candidate-page').textContent=(Math.floor(page/4)+1)+' / '+Math.max(1,Math.ceil(result.total/4));
  sync();
  if(direction)$('candidates').scrollIntoView({block:'nearest'});
  revealRows(document.querySelector('aside'),'#candidates article',direction);
}
async function refreshPage(){
  const requested=offset,result=await call('online.query',{offset:requested,limit:12});
  if(requested!==offset){refreshQueued=true;return;}
  if(!result.tasks.length&&requested){
    offset=Math.max(0,(Math.ceil(result.total/12)-1)*12);refreshQueued=true;return;
  }
  const lastPhase=currentTask()?.phase;
  tasks=result.tasks;total=result.total;downloadBusy=result.downloadBusy;
  if(!downloadBusy)rechecking=null;
  stopped=new Set(result.stoppedProviders||[]);
  $('resume-queue').hidden=!result.pausedCount;
  label($('resume-queue'),'play','继续上次 '+(result.pausedCount||0)+' 项下载队列');
  sourceLanguage=result.language;
  if(!changingLanguage)$('language').value=sourceLanguage;
  const last=selected;
  selected=tasks.some(value=>value.taskId===selected)?selected:tasks[0]?.taskId||null;
  if(last!==selected){candidateOffset=0;candidateSignature='';$('candidates').replaceChildren();}
  const signature=JSON.stringify(tasks.map(t=>[t.taskId,t.videoName]));
  if(signature!==taskSignature){
    taskSignature=signature;
    const options=tasks.map(task=>{
      const option=el('option','',task.videoName);option.value=task.taskId;option.title=task.videoName;return option;
    });
    taskSelection.replaceChildren(...options);
    taskSelection.size=Math.min(Math.max(2,tasks.length),5);
    taskSelection.style.height=tasks.length===1?'47px':'';
  }
  if(taskSelection.value!==(selected||''))taskSelection.value=selected||'';
  $('page').textContent=total<=12?total+' 个视频':(Math.floor(offset/12)+1)+' / '+Math.ceil(total/12);
  if(last!==selected||!drafts.has(selected))loadInput();
  const task=currentTask();
  if(task && last===selected && lastPhase && task.phase!==lastPhase){
    if(task.phase==='review_ready')cue('finish');
    else if(task.phase==='candidates_ready')cue('ready');
    else if(task.phase==='interrupted')cue('review');
    else if(task.phase==='failed'&&!task.reason)cue('error');
  }
  if(task?.reason&&['failed','interrupted','awaiting_user'].includes(task.phase)&&!$('search').hasAttribute('data-continue'))notice(task.reason,task.phase==='failed'?'error':'');
  else if(task?.phase==='review_ready'&&lastPhase!==task.phase)notice('下载完成。在左侧点「匹配到当前视频」即可核对字幕。','success');
  else if(task?.phase==='candidates_ready'&&lastPhase!==task.phase)notice('已找到候选字幕，请核对语言和版本。','success');
  else if(!task)notice('选择字幕后会回到对应的视频，确认整理前不会写入文件。');
  sync();
  if(!selected){
    candidateTicket++;candidateSignature='';$('candidates').replaceChildren();
    $('candidate-prev').parentElement.hidden=true;
  }
  const justReady=task?.phase==='review_ready'&&lastPhase!==task.phase;
  await Promise.all([downloads(justReady?0:downloadOffset),candidates()]);
  if(justReady&&selected===task.taskId)$('downloads').querySelector('.match-download')?.closest('article')?.scrollIntoView({block:'nearest'});
}
function refresh(){
  if(refreshing){refreshQueued=true;return refreshing;}
  refreshing=(async()=>{do{refreshQueued=false;await refreshPage();}while(refreshQueued);})().finally(()=>{refreshing=null;});
  return refreshing;
}
function bind(id,fn){
  $(id).addEventListener('click',event=>perform(event.currentTarget,fn).catch(error=>notice(errorMessage(error),'error')));
}
$('query').addEventListener('input',()=>{saveInput();sync();});
$('provider').addEventListener('change',()=>{
  saveInput();sync();notice(stopped.has($('provider').value)?'这个来源已暂停。请恢复来源，或改用其他来源。':'点击查找字幕后，才会使用新来源。');
});
$('erase-query').onclick=()=>{
  $('query').value='';$('query').dispatchEvent(new Event('input',{bubbles:true}));$('query').focus();
};
$('search').onclick=()=>{
  if(!selected||busy)return;
  const query=$('query').value.trim();
  if(!query){
    notice('请先输入电影或剧集名称。','error');invalid($('query'),$('notice'));return;
  }
  return run($('search'),'online.start',{taskId:selected,query,provider:$('provider').value},'正在打开字幕网站…');
};
$('query').addEventListener('keydown',event=>{
  if(event.key==='Enter'&&!event.isComposing&&!event.repeat){event.preventDefault();$('search').click();}
});
$('cancel').onclick=()=>selected&&run($('cancel'),'online.cancel',{taskId:selected},'正在取消…',
  downloadPhases.includes(currentTask()?.phase)?'已取消下载。':'已取消查找。');
taskSelection.addEventListener('change',()=>{
  cue('select');selected=taskSelection.value;candidateOffset=0;candidateSignature='';
  $('candidates').replaceChildren();$('candidate-prev').parentElement.hidden=true;
  loadInput();sync();notice('已切换视频，核对片名后再开始查找。');
    downloads().catch(()=>{});
  candidates().catch(()=>{});
});
$('language').addEventListener('change',async()=>{
  if(changingLanguage)return;
  changingLanguage=true;sync();
  try{sourceLanguage=(await call('online.configure',{language:$('language').value})).language;cue('save');notice('已保存语言偏好，下次查找时使用。','success');}
  catch{$('language').value=sourceLanguage;}
  finally{changingLanguage=false;sync();}
});
bind('refresh',async()=>{await refresh();if(!currentTask()?.reason)notice('已刷新查找任务和下载状态。','success');});
async function taskPage(delta){
  const old=offset;offset=Math.max(0,old+delta);candidateOffset=0;
  try{await refresh();}catch(error){offset=old;sync();throw error;}
}
bind('previous',()=>taskPage(-12));bind('next',()=>taskPage(12));
bind('candidate-prev',()=>candidates(Math.max(0,candidateOffset-4)));
bind('candidate-next',()=>candidates(candidateOffset+4));
providerToggle.onclick=()=>{
  const provider=$('provider').value,enabled=stopped.has(provider);
  return run(providerToggle,'online.provider',{provider,enabled},'',enabled?'已恢复该来源。':'此来源已暂停，恢复后可继续查找。');
};
const stopChange=api.onChange(()=>refresh().catch(()=>{})),stopNotice=api.onNotice(message=>notice(message)),stopAppearance=api.onAppearance(applyAppearance);
const stopVerification=api.onVerification(event=>{
  if(event.taskId!==selected)return;
  if(event.state!=='waiting'&&verification?.epoch!==event.epoch)return;
  verification=event.state==='clear'?null:event;
  sync();
});
window.addEventListener('pagehide',()=>{stopChange();stopNotice();stopAppearance();stopVerification();},{once:true});
try{
  applyAppearance(await api.appearance());await refresh();
  reveal(document.querySelector('.web-art'));
  document.documentElement.dataset.ready='true';
}catch{notice('连接未完成，请返回工作台重新打开在线字幕。','error');}

async function confirmAction(title,body,action,danger=false){
  const dialog=$('confirmation');if(dialog.open)return false;
  cue('confirm');
  $('confirmation-title').textContent=title;$('confirmation-body').textContent=body;dialog.returnValue='cancel';
  dialog.dataset.danger=String(danger);
  dialog.querySelector('[value=confirm]').textContent=action;
  const result=new Promise(resolve=>dialog.addEventListener('close',()=>resolve(dialog.returnValue==='confirm'),{once:true}));
  dialog.showModal();return result;
}
function downloadCommand(text,glyph,callback,style=''){
  const control=button(text,style,e=>callback(e.currentTarget),glyph);
  control.dataset.command='';return control;
}
async function downloads(page=downloadOffset){
  const ticket=++downloadTicket;
  const rowId=currentTask()?.rowId;
  const result=await call('online.downloads',{offset:page,limit:5,...(rowId?{rowId}:{})});
  if(ticket!==downloadTicket)return;
  if(rechecking)result.rows=result.rows.map(row=>row.artifactId===rechecking&&row.status==='interrupted'?
    {...row,status:'preparing',canRecheck:false,canResume:false}:row);
  if(!result.rows.length&&page)return downloads(Math.max(0,page-5));
  const signature=JSON.stringify([page,selected,result.total,result.rows,result.rows.map(row=>expandedQuality.has(row.artifactId))]);
  if(signature===downloadSignature)return;
  const direction=page===downloadOffset?0:page>downloadOffset?8:-8;
  const fragment=document.createDocumentFragment();
  const state={receiving:'正在下载…',downloading:'正在下载…',preparing:'正在检查和解压…',ready:'下载完成',interrupted:'下载中断',compacted:'已释放缓存'};
  for(const row of result.rows){
    const artifactId=row.artifactId,params={artifactId,acknowledged:true};
    const card=el('article','candidate');
    const description=[row.videoName,row.imported?'已加入工作台':row.canRecheck?'已下载，检查未完成':state[row.status],row.status==='interrupted'?row.message:''].filter(Boolean).join(' · ');
    card.append(el('p','',row.name),el('small','',description));
    if(row.seasonPack&&row.episodeCount){
      const episodes=row.episodes.join(' / ')+(row.episodeCount>row.episodes.length?' …':'');
      card.append(el('small','match-help','本次扫描可用 · '+episodes));
    }
    if(row.canRecheck){
      card.append(el('small','','原文件已下载，重新检查无需联网。'));
      card.append(downloadCommand('重新检查缓存','refresh',control=>
        run(control,'online.retryDownload',{...params,cacheOnly:true},'正在本地检查和解压字幕…'),'primary'));
    }
    if(row.status==='ready'&&row.fileCount){
      const task=currentTask();
      if(row.target&&(!task||row.target.rowId===task.rowId)){
        const caption=row.seasonPack?(row.episodeCount===1?'匹配 '+row.episodes[0]:'按季集匹配 · '+row.episodeCount+' 集')
          :task?'匹配到当前视频':'匹配到原视频';
        const match=downloadCommand(caption,'pair',control=>{
          if((task?.taskId||null)!==selected){notice('已切换视频，请重新选择字幕。');return;}
          return run(control,'online.match',{...params,...row.target,...(task?{taskId:task.taskId}:{})},
            '正在核对视频和字幕…');
        },'primary match-download');
        match.title=row.seasonPack?'按剧名和季集加入候选，保留已有字幕，核对后再整理。':'匹配到 '+row.videoName+'，确认整理前不会写入文件';
        card.append(match);
      }else if(row.target&&task)card.append(el('small','match-help','切换到上方对应的视频后可直接匹配。'));
      else if(!row.target)card.append(el('small','match-help',row.seasonPack?'当前未找到对应的可用集数，请检查已扫描的视频和暂存字幕。':'请先在工作台扫描原视频所在的目录。'));
      const expanded=expandedQuality.has(artifactId);
      const show=button(expanded?'收起字幕检查':'查看字幕检查结果','',()=>perform(show,async()=>{
        if(expanded)expandedQuality.delete(artifactId);else expandedQuality.add(artifactId);
        try{await downloads();}
        catch(error){
          if(expanded)expandedQuality.add(artifactId);else expandedQuality.delete(artifactId);
          throw error;
        }
      }).catch(error=>notice(errorMessage(error),'error')),'checklist');
      show.setAttribute('aria-expanded',String(expanded));card.append(show);
      if(expanded){
        const files=el('div','quality-files');card.append(files);
        await qualityFiles(files,row,qualityOffsets.get(artifactId)||0);
        if(ticket!==downloadTicket)return;
      }
    }
    if(row.canResume)card.append(downloadCommand('重试 / 核对续传','refresh',async control=>{
      if(await confirmAction('重试这份字幕？','服务器支持且对象未变化时续传，否则重新下载。不会自动整理视频目录。','重试'))
        await run(control,'online.retryDownload',params,'正在核对下载状态…');
    }));
    if(row.imported&&row.status!=='compacted')card.append(downloadCommand('释放可回收缓存','disk',async control=>{
      if(await confirmAction('释放这份已导入缓存？','只移除内容未变化且无引用的文件，保留当前草稿、恢复、撤销文件和所需目录。导入超过 30 天的缓存也会自动按此规则回收。','释放缓存',true))
        await run(control,'online.compactDownload',params,'正在核对并释放可回收文件…');
    }));
    if(!row.imported&&!['receiving','downloading','preparing','compacted'].includes(row.status)){
      card.append(downloadCommand('清除此缓存','trash',async control=>{
        if(await confirmAction('清除这份下载缓存？','仅删除这份未导入下载及其解压文件。受恢复或撤销记录保护的文件不会被删除。','清除缓存',true))
          await run(control,'online.discardDownload',params,'正在核对下载缓存…');
      },'danger'));
    }
    fragment.append(card);
  }
  if(ticket!==downloadTicket)return;
  downloadOffset=page;downloadSignature=signature;downloadRows=result.rows;
  $('downloads').replaceChildren(fragment);qualityPanel.sync();
  $('import-ready').hidden=downloadRows.filter(row=>row.status==='ready'&&!row.imported).length<2;
  $('no-downloads').hidden=Boolean(downloadRows.length);
  $('downloads-prev').parentElement.hidden=!page&&result.total<=5;
  $('downloads-prev').disabled=!page;$('downloads-next').disabled=page+result.rows.length>=result.total;
  $('downloads-page').textContent=(Math.floor(page/5)+1)+' / '+Math.max(1,Math.ceil(result.total/5));
  sync();
  if(direction)$('downloads').scrollIntoView({block:'nearest'});
  revealRows(document.querySelector('aside'),'#downloads article',direction);
}
async function qualityFiles(host,row,offset){
  try{
    const page=await call('online.qualityFiles',{artifactId:row.artifactId,offset,limit:5});
    host.replaceChildren();
    for(const file of page.entries){const title=document.createElement('p');title.textContent=file.name;
    const summary=document.createElement('small');
    if(file.available===false){summary.textContent='已移出暂存或文件发生变化';host.append(title,summary);continue;}
    summary.textContent=file.quality?.status==='unsupported'&&file.quality.format==='sup'?
      'SUP 是图形字幕，可以匹配。请在播放器中核对画面和时间轴。':
      file.quality?.status==='clean'?'已完成轻量检查；仍需核对影视版本与时间轴':'存在问题或尚未完整检查，请展开核对';
      const panel=document.createElement('div');host.append(title,summary,panel);
      qualityPanel.mount(panel,{scope:'online',artifactId:row.artifactId,fileIndex:file.fileIndex});
    }
    const previous=document.createElement('button');previous.textContent='上一组文件';previous.disabled=!offset;
    previous.onclick=()=>{const next=Math.max(0,offset-5);qualityOffsets.set(row.artifactId,next);qualityFiles(host,row,next);};
    const next=document.createElement('button');next.textContent='下一组文件';next.disabled=page.nextOffset==null;
    next.onclick=()=>{qualityOffsets.set(row.artifactId,page.nextOffset);qualityFiles(host,row,page.nextOffset);};if(offset||page.nextOffset!=null)host.append(previous,next);
  }catch(error){host.textContent=`检查结果未载入：${error.message}`;}
}
$('download-selected').onclick=()=>{
  const taskIds=tasks.filter(task=>task.phase==='selected').map(task=>task.taskId);
  if(taskIds.length)run($('download-selected'),'online.download',{taskIds,acknowledged:true},'正在准备批量下载…');
};
function importDownloads(control,artifactIds){
  return run(control,'online.import',{artifactIds,acknowledged:true},'正在将字幕加入工作台，请回到工作台核对匹配。');
}
$('import-ready').onclick=()=>{
  const ids=downloadRows.filter(row=>row.status==='ready'&&!row.imported).map(row=>row.artifactId);
  if(ids.length)importDownloads($('import-ready'),ids);
};
bind('open-cache',()=>call('online.cache'));
bind('downloads-prev',()=>downloads(Math.max(0,downloadOffset-5)));
bind('downloads-next',()=>downloads(downloadOffset+5));
$('use-page').onclick=()=>{
  if(selected)run($('use-page'),'online.usePage',{taskId:selected,acknowledged:true},'正在读取右侧字幕页面…');
};
$('resume-queue').onclick=async()=>{
  if(await confirmAction('继续上次下载队列？','重新打开已选候选页面。不会自动修改媒体，中断的下载也可在暂存列表单独续传。','继续下载'))
    run($('resume-queue'),'online.resumeQueue',{acknowledged:true},'正在恢复下载队列…');
};
$('try-backup').onclick=()=>{
  const next=backup();if(!next||busy)return;
  $('provider').value=next;saveInput();sync();$('search').click();
};
