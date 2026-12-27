import {windowInactive,onWindowVisibility} from '../visibility.js';
import {transferRefresh} from './transfer-refresh.js';
import {completeDownload} from './outcomes.js';
import {el,button,iconNode} from './icons.js';
import {selection,bytes} from './transfer-selection.js';
import {sample,monitor,tuningDialog} from './transfer-telemetry.js';
import {cue,accent} from './feedback-cues.js';
import {enter,queueTransition} from './studio.js';
import {perform,invalid,revealRows} from './interaction.js';
import {subtitleFlow,noticeOf,displayState} from './subtitle-flow.js';

const $=id=>document.getElementById('dl-'+id);
const labels={baidu:'百度网盘',quark:'夸克网盘',pan123:'123 云盘',mega:'MEGA',torrent:'BT'};
const states={completed:'已完成',failed:'需处理',running:'下载中',queued:'排队中',paused:'已暂停'};
const api=globalThis.yingxuHost?.transfers;
async function call(op,p={}){
  const result=await (op==='drop'?api.drop(p):api.call(op,p));
  if(!result.ok)throw Error(result.message);
  return result.data;
}
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function picture(data){
  const match=/^data:image\/(png|jpeg|gif|webp);base64,([\w+/=]+)$/.exec(data);
  if(!match||data.length>2000000)throw Error('无法显示验证图片，请重新获取。');
  const buf=Uint8Array.from(atob(match[2]),c=>c.charCodeAt(0));
  const bitmap=await createImageBitmap(new Blob([buf],{type:'image/'+match[1]}));
  const canvas=el('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
  canvas.getContext('2d').drawImage(bitmap,0,0);bitmap.close();
  return canvas;
}
export function mountTransfers({adapter,store,load,toast,burst,dismissSuccess}){
  const center=document.getElementById('transfer-center'),workspace=document.querySelector('.workspace');
  const local=document.getElementById('mode-local'),download=document.getElementById('mode-download');
  const dlg=$('dialog'),body=$('body'),actions=$('actions'),queue=$('queue');
  const automatic=new Set(),submitted=new Set();
  const history=new Map(),cards=new Map(),waiting=new Map();
  let tuning={public:false,shareKiB:0,count:0,status:'off'},liveDialog=null;
  let reading=false,adding=false,session=null,tab='queue',batches=[],received=false,changing=false;
  let generation=0,modalId=0,answer=null,captchaPending=false,request=0,applied=0;
  function message(text,error=false){
    $('message').textContent=text;$('message').classList.toggle('dl-danger',error);
    if(error)cue('error');
  }
  function error(e){
    if(dlg.open){$('error').textContent=e.message;cue('error');}
    else if(!center.hidden)message(e.message,true);
    else toast(e.message,{tone:'error'});
  }
  const run=fn=>async(...args)=>{
    const target=args[0]?.currentTarget;
    try{return await perform(target?.matches?.('button')?target:null,()=>fn(...args));}
    catch(e){error(e);}
  };
  const flow=subtitleFlow({call,run,refresh,choose,prompt,message,toast,getBatch:id=>batches.find(b=>b.id===id)});
  function show(on){
    const changed=on===center.hidden;
    document.body.dataset.page=on?'downloads':'local';
    local.setAttribute('aria-pressed',!on);download.setAttribute('aria-pressed',on);
    workspace.hidden=on;center.hidden=!on;
    if(changed)document.dispatchEvent(new Event('yingxu:workspace-change'));
    if(changed){enter(on?center:workspace,on?18:-18);cue('navigate');}
    if(on){if(changed&&received)draw();run(()=>refresh())();if(!session)$('link').focus();}
    else window.dispatchEvent(new Event('resize'));
    document.title=on?'映序 · 下载中心':'映序 · 字幕工作台';
  }
  function choose(next){
    const changed=tab!==next;
    tab=next;
    if(changed&&(next==='files'||next==='pending'))dismissSuccess?.();
    queue.hidden=$('state').hidden=next!=='queue';$('refresh').hidden=next==='files';
    $('pending').hidden=next!=='pending';$('pending-tab').setAttribute('aria-pressed',next==='pending');
    $('picker').hidden=next!=='files';$('files-tab').hidden=!session;
    $('files-tab').setAttribute('aria-pressed',next==='files');
    $('queue-tab').setAttribute('aria-pressed',next==='queue');
    draw();
    if(changed){
      if(next==='queue')updates.visibility();
      enter(next==='queue'?queue:next==='pending'?$('pending'):$('picker'),next==='queue'?-12:12);
      if(!reading&&!adding)cue('navigate');
    }
  }
  local.parentNode.hidden=false;document.body.dataset.page='local';
  local.onclick=()=>show(false);download.onclick=()=>show(true);
  const start=button('从网盘或种子下载','secondary',()=>show(true),'transfer');
  start.id='welcome-download';
  const entry=document.getElementById('empty-action'),pair=el('div','dl-line welcome-pair');
  entry.classList.replace('secondary','primary');
  entry.before(pair);pair.append(entry,start);
  $('files-tab').onclick=()=>choose('files');$('queue-tab').onclick=()=>choose('queue');
  $('pending-tab').onclick=()=>choose('pending');
  $('state').onchange=draw;
  $('refresh').onclick=run(async()=>{
    await refresh(true);
    if(!reading&&!adding)message('已刷新 · 共 '+batches.length+' 个下载任务');
  });
  $('path').onclick=run(async()=>{
    const before=$('path').title;
    directory(await call('directory'));
    if($('path').title!==before)toast('已设为默认下载文件夹，已有任务位置不变。',{tone:'success'});
  });
  let currentDirectory;
  function directory(path){
    if(currentDirectory===path)return;
    currentDirectory=path;
    const parts=path.split(/[\\/]/);
    const short=path.length>34?'…\\'+parts.slice(-2).join('\\'):path;
    $('dir').textContent='保存到 '+short;
    $('path').title='更改默认下载文件夹，重启保留 · '+path;
    $('path').setAttribute('aria-label',$('path').title);
  }
  function close(value=null){
    liveDialog=null;
    modalId++;if(dlg.open)dlg.close();
    document.dispatchEvent(new Event('yingxu:overlay'));
    const respond=answer;answer=null;respond?.(value);
    if(captchaPending)setTimeout(run(checkCaptcha),150);
  }
  $('close').onclick=()=>close();
  dlg.oncancel=e=>{e.preventDefault();close();};
  function modal(title,desc){
    liveDialog=null;
    if(answer)close();
    modalId++;
    $('dialog-title').textContent=title;$('error').textContent='';
    body.replaceChildren();actions.replaceChildren();
    if(desc)body.append(el('p','',desc));
    if(!dlg.open){dlg.showModal();document.dispatchEvent(new Event('yingxu:overlay'));}
    else{enter(body,9);dlg.scrollTop=0;}
    return modalId;
  }
  function prompt(title,desc,ok,input=null,extra=null){
    modal(title,desc);
    flow.confirm();
    if(extra)body.append(extra);
    if(input)body.append(input);
    const submit=()=>{
      if(input&&!input.value.trim()){
        $('error').textContent='请填写'+(input.getAttribute('aria-label')||'所需信息')+'。';
        input.addEventListener('input',()=>{$('error').textContent='';},{once:true});
        invalid(input,$('error'));return;
      }
      close(input?input.value.trim():true);
    };
    const remove=ok==='确认移除';
    actions.append(button('稍后处理','secondary',()=>close()),button(ok,remove?'primary dl-destructive':'primary',submit,remove?'trash':null));
    if(input){
      input.focus();input.onkeydown=e=>{if(!e.isComposing&&e.key==='Enter')submit();};
    }
    return new Promise(resolve=>{answer=resolve;});
  }
  function field(label){
    const node=el('input');node.placeholder=label;node.maxLength=128;node.autocomplete='off';node.setAttribute('aria-label',label);
    return node;
  }
  async function checkCaptcha(){
    if(dlg.open){captchaPending=true;return;}
    captchaPending=false;
    const c=(await call('captchas'))?.[0];
    if(!c)return;
    const img=await picture(c.image);
    if(dlg.open){captchaPending=true;return;}
    const code=await prompt('网盘验证',c.prompt,'提交',field('输入验证码'),img);
    await call('captcha',{id:c.id,code:code||''});
    setTimeout(run(checkCaptcha),500);
  }
  async function accounts(){
    const ticket=modal('网盘账号','扫码授权后，登录信息由当前 Windows 用户加密保存。MEGA 公开分享无需登录。');
    const pending=el('p','dl-pending','正在读取账号状态…');body.append(pending);
    const list=await call('accounts').finally(()=>pending.remove());
    if(ticket!==modalId)return;
    for(const a of list){
      const row=el('div','dl-line dl-account'),provider=a.provider;
      row.dataset.provider=provider;
      const icon=iconNode('cloud','provider-mark');
      row.append(icon,el('strong','',labels[provider]),el('span','dl-grow',a.loggedIn?a.nickname||'已登录':'未登录'));
      if(a.loggedIn)row.append(button('退出账号','secondary',run(async()=>{await call('logout',{provider});if(ticket===modalId)await accounts();}),'exit'));
      else row.append(button('扫码登录','secondary',run(()=>qr(provider)),'login'));
      body.append(row);
    }
    revealRows(body,'.dl-account');actions.append(button('完成','primary',()=>close(),'check'));
  }
  async function qr(provider){
    const ticket=modal(labels[provider]+'登录','正在请求二维码…');
    actions.append(button('返回账号列表','secondary',run(accounts),'left'));
    const code=await call('startQR',{provider});
    if(ticket!==modalId)return;
    const canvas=await picture(code.image);if(ticket!==modalId)return;
    const info=el('p','',code.hint||'请用对应的网盘客户端扫码');
    body.replaceChildren(canvas,info);
    for(let n=0;n<100&&ticket===modalId;n++){
      await delay(1800);if(ticket!==modalId)return;
      const {state}=await call('pollQR',{provider,qrId:code.id});
      if(ticket!==modalId)return;
      if(state==='confirmed'){message('已登录 '+labels[provider]+'，可继续下载。');return accounts();}
      if(state==='scanned')info.textContent='扫码成功，请在手机上确认。';
      if(['expired','rejected'].includes(state))break;
    }
    if(ticket===modalId){info.textContent='二维码已失效或登录已取消。';actions.append(button('重新获取','primary',run(()=>qr(provider)),'refresh'));}
  }
  $('accounts').onclick=run(accounts);
  function lock(){
    center.dataset.reading=String(reading);
    $('resolve-name').textContent=reading?'解析中…':'解析链接';
    $('add-name').textContent=adding?'创建中…':$('sub-note').hidden?'开始下载':'下载并配字幕';
    $('add').setAttribute('aria-busy',String(adding));
    $('link').setAttribute('aria-busy',String(reading));
    for(const k of ['resolve','seed','link','discard','path','erase'])$(k).disabled=reading||adding;
    $('cancel').hidden=!reading;$('picker').inert=reading||adding;
  }
  const reset=selection({adapter,store,run,message,submit});
  function discard(){
    generation++;session=null;reset([]);choose('queue');return call('cancel');
  }
  $('discard').onclick=run(async()=>{await discard();message('列表已关闭。');});
  $('cancel').onclick=run(async()=>{reading=false;lock();close();await discard();message('已取消解析。');});
  function syncLink(){
    $('erase').hidden=!$('link').value;
    $('paste-hint').hidden=!!$('link').value;
    if($('message').classList.contains('dl-danger'))message('可粘贴网盘分享或磁力链接，也可拖入 .torrent 文件。');
    $('link').removeAttribute('aria-invalid');$('link').removeAttribute('aria-errormessage');
  }
  $('erase').onclick=()=>{$('link').value='';syncLink();$('link').focus();};
  $('link').oninput=syncLink;
  async function open(op,p){
    if(reading||adding||dlg.open)return;
    if(op==='source'){
      syncLink();
      if(!p.text){
        message('请先粘贴网盘分享或磁力链接。种子文件可以直接拖入窗口。',true);
        invalid($('link'),$('message'));return;
      }
    }
    reading=true;lock();const ticket=++generation;
    let identified=false;
    try{
      const links=await call(op,p);
      if(!links?.length||ticket!==generation)return;
      identified=true;
      let link=links[0];
      const switching=session?'切换后当前勾选将被清空，已开始的任务会保留。':'';
      const network='获取磁力文件列表需要连接 BT 网络，其他节点能看到你的公网 IP。仅下载有权使用的内容。';
      if(links.length>1){
        const list=el('select');list.setAttribute('aria-label','选择分享');
        for(const l of links)list.add(new Option((labels[l.provider]||l.name)+' · '+l.label,String(l.index+1)));
        const selected=await prompt('识别到多个链接','请选择本次要打开的分享。'+(links.some(l=>l.magnet)?network:'')+switching,'连接并解析',list);
        if(!selected)return;link=links[Number(selected)-1];
      }else if(link.magnet||session){
        const title=link.magnet?'解析磁力链接':'切换分享';
        if(!await prompt(title,(link.magnet?network:'')+switching,link.magnet?'连接并解析':'切换'))return;
      }
      session=null;choose('queue');let pwd='',result;
      while(ticket===generation){
        message('正在解析 '+labels[link.provider]+'，读取目录中…');
        result=await call('open',{index:link.index,pwd,network:link.magnet});
        if(ticket!==generation)return;
        if(!result.password)break;
        pwd=await prompt(result.password,result.wrong?'上次输入不正确，请重新输入。':'这个分享需要验证。','继续',field(result.password));
        if(!pwd){message('已取消验证。');return;}
      }
      if(ticket!==generation)return;
      const items=[];
      while(items.length<result.total){
        const entries=await call('page',{key:result.key,offset:items.length});
        if(ticket!==generation)return;
        if(!entries.length)throw Error('文件列表已失效，请重新解析。');
        items.push(...entries);
      }
      session=result;reset(items);choose('files');
      if(!result.partial)cue('ready',$('files-tab'));
      $('link').value='';syncLink();$('title').textContent=result.title;$('title').title=result.title;
      const tip=result.provider==='torrent'?'开始下载会连接 BT 网络，其他节点可看到你的公网 IP。请勿下载无权使用的内容。':
        ['quark','pan123'].includes(result.provider)?'下载时可能会转存到账号的映序中转目录，完成或取消后清理本次中转副本。':'下载到独立目录，完成后可送入字幕工作台。';
      $('note').textContent=[result.note,tip].filter(Boolean).join(' ');
      message((result.partial?'部分目录读取失败或列表已截断。':'')+'已读取 '+items.length+' 个可选文件，已过滤 '+result.ignored+' 项。',result.partial);
    }catch(e){
      if(ticket===generation){
        if(op==='source'&&!identified&&!center.hidden){
          $('link').disabled=false;
          invalid($('link'),$('message'));
        }
        throw e;
      }
    }
    finally{if(ticket===generation){reading=false;lock();}}
  }
  $('resolve').onclick=run(()=>open('source',{text:$('link').value.trim()}));
  $('seed').onclick=run(()=>open('local'));
  $('link').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)$('resolve').click();};
  $('link').onpaste=e=>{
    const raw=e.clipboardData.getData('text');
    if(/[\n\r]/.test(raw)){e.preventDefault();$('link').value=raw.replace(/[\n\r]+/g,' ').slice(0,16383);syncLink();}
  };
  async function submit(keys,auto){
    if(!session||adding)return;
    adding=true;lock();
    try{
      message('正在创建任务…');
      const result=await call('add',{key:session.key,keys,auto,confirmed:true,subtitles:flow.settings()});
      submitted.add(result.id);
      if(!result.problem)cue('enqueue',$('queue-tab'));
      if(auto)automatic.add(result.id);
      session=null;reset([]);$('state').value='';choose('queue');
      message(result.problem||'下载保存在独立目录。关闭映序会暂停下载，下次打开可手动继续。',!!result.problem);
      await refresh(true);
    }finally{adding=false;lock();}
  }

  async function handoff(batch,mode,auto=false){
    if(changing||store.busy)throw Error('请先结束工作台当前任务。');
    changing=true;
    try{
      const id=batch.id,replace=!!store.summary.folderId;
      if(mode==='scan'){
        if(replace&&(auto||!await prompt('切换工作目录','这会结束当前目录的审阅并扫描本批次，未完成的审阅可能丢失。不会自动执行整理。','切换并扫描')))return;
        await call('handoff',{id,mode,replace,confirmed:true});show(false);
        return;
      }
      if(!store.summary.scanId||!store.summary.counts.all)throw Error('请先到字幕工作台扫描要匹配的视频目录。');
      const context=store.params(),target=store.details?.video?.name;
      const rowId=store.selectedId,select=el('select');
      select.setAttribute('aria-label','匹配范围');select.add(new Option('按文件名和集数匹配当前目录','all'));
      if(target&&rowId)select.add(new Option('仅单份字幕指定给 '+target,'one'));
      const scope=await prompt('加入字幕候选','检查本批次已完成的字幕和压缩包。无法确认归属的仅列为候选，已有匹配不会被替换。','导入并审阅',select);
      if(!scope)return;
      const result=await call('handoff',{id,mode,...context,rowId:scope==='one'?rowId:undefined,confirmed:true});
      let ok=false;
      try{
        const summary=await adapter.waitJob(result.jobId);
        ok=true;show(false);await load('restore');
        if(scope==='one'&&rowId)await store.select(rowId);
        toast('已导入 '+summary.imported+' 份，'+summary.assigned+' 项匹配待确认。其余可在候选列表中选择。',{tone:'success',cue:'import'});
      }finally{await call('finish',{id,token:result.token,ok});}
    }finally{changing=false;}
  }
  function indicate(){
    const badge=$('bt-badge');
    badge.hidden=!tuning.public&&!tuning.shareKiB;
    badge.textContent=[tuning.public?(tuning.status==='saved'?'Tracker 已保存':'Tracker +'+tuning.count):'',tuning.shareKiB?'↑ '+tuning.shareKiB+' KiB/s':''].filter(Boolean).join(' · ');
  }
  function settings(){
    const ticket=modal('BT 下载设置','保存后立即应用于所有 BT 任务，重启映序后仍然生效。');
    const update=tuningDialog({state:tuning,body,actions,run,cancel:()=>close(),save:async params=>{
      tuning=await call('btTuning',params);indicate();
      if(ticket===modalId)close();
      toast('BT 设置已保存，重启后仍然生效。',{tone:'success'});
      await refresh();
    }});
    liveDialog=()=>update(tuning);
  }
  $('bt').onclick=settings;
  async function detail(batch,offset=0){
    const ticket=modal('下载详情',batch.title);
    const panel=batch.provider==='torrent'?monitor(true):null;
    const infoLines=[];
    if(panel){
      body.append(panel.root);
      liveDialog=()=>{
        const current=batches.find(b=>b.id===batch.id);
        panel.render(current,history.get(batch.id),tuning);
        // One BT task represents the whole torrent. Do not overwrite per-file
        // values with the batch total if the engine returns multiple tasks.
        if(current&&infoLines.length===1&&current.expected===1)
          infoLines[0].textContent=describe(current,current.state==='failed'?current.note:'');
      };
      liveDialog();
      actions.append(button('BT 设置','secondary',settings,'signal'));
    }
    function describe(file,error=file.error){
      return states[file.state]+' · '+bytes(file.done)+' / '+bytes(file.size)+(error?' · '+error:'');
    }
    const files=await call('files',{id:batch.id,offset});
    if(ticket!==modalId)return;
    const fragment=document.createDocumentFragment();
    for(const file of files){
      const row=el('div','dl-info-row'),info=el('p','',describe(file));
      infoLines.push(info);
      row.append(el('strong','',file.name),info);fragment.append(row);
    }
    body.append(fragment);
    if(!files.length)body.append(el('p','','没有关联任务，请移除此记录并重新解析。'));
    if(offset)actions.append(button('上一页','secondary',run(()=>detail(batch,offset-80)),'left'));
    if(files.length===80&&offset+80<batch.expected)actions.append(button('下一页','secondary',run(()=>detail(batch,offset+80)),'arrow'));
    actions.append(button('完成','primary',()=>close(),'check'));
    revealRows(body,'.dl-info-row',offset?9:0);
  }
  async function operate(op,b){
    if(op==='remove'&&!await prompt('移除任务记录','停止本批下载并清理未完成的数据。已下载完成的文件会保留。','确认移除'))return;
    if(waiting.has(b.id))return;
    const refocus=cards.get(b.id)?.row.contains(document.activeElement);
    waiting.set(b.id,op);
    cards.get(b.id)?.pending();
    try{
      await call(op,{id:b.id,confirmed:true});
      if(op!=='reveal')await refresh();
      if(op==='pause'||op==='resume')cue(op,cards.get(b.id)?.row.querySelector('.dl-mark'));
      if(op==='remove')cue('close');
      if(op==='remove')message('任务记录已移除，已完成的文件会保留。');
    }finally{
      waiting.delete(b.id);
      const card=cards.get(b.id);card?.pending();
      if(refocus&&document.activeElement===document.body&&!center.hidden&&tab==='queue'&&!document.querySelector('dialog[open]')){
        const next=op==='pause'?'resume':op==='resume'?'pause':op;
        (card?.row.querySelector('[data-op="'+next+'"]')||card?.row.querySelector('[data-op=detail]')||$('refresh')).focus({preventScroll:true});
      }
    }
  }
  function batchRow(b){
    const row=el('article','dl-task'),head=el('div','dl-line');
    row.dataset.batch=b.id;
    head.append(iconNode(b.completed?'check':b.provider==='torrent'?'seed':'cloud','dl-mark'),el('strong','dl-grow',b.title),el('span','dl-label',labels[b.provider]),el('strong','dl-state '+b.state,states[b.state]));
    head.title=b.title;
    row.dataset.state=b.state;
    const percent=el('span','dl-percent');
    head.insertBefore(percent,head.querySelector('.dl-label'));
    const bar=el('progress');bar.max=100;bar.setAttribute('aria-label',b.title+' 下载进度');
    const foot=el('div','dl-line'),buttons=el('div','dl-line dl-buttons');
    const info=el('span','dl-grow');
    foot.append(info,buttons);
    const names={pause:'pause',resume:b.state==='failed'?'refresh':'play',remove:'trash',detail:'info',reveal:'folder',scan:'video',subs:'inbox'};
    const act=(title,op,style='text-button')=>{
      const fn=op==='detail'?()=>detail(b):['scan','subs'].includes(op)?()=>handoff(b,op):()=>operate(op,b);
      const action=button(title,style,run(fn),names[op]);action.dataset.op=op;
      action.setAttribute('aria-label',title+' · '+b.title);buttons.append(action);
    };
    if(b.state==='running')act('暂停','pause','secondary');
    if(b.state==='paused')act('继续','resume','secondary');
    if(b.state==='failed'&&b.retryable)act('重试','resume','secondary');
    if(b.completed&&b.hasVideo)act('扫描视频','scan','secondary');
    if(b.completed&&b.hasSubs)act(b.imported?'再次导入':'导入字幕','subs',b.hasVideo?'secondary':'primary');
    act('打开目录','reveal');act('详情','detail');act('移除','remove');
    const panel=b.bt?monitor():null;
    row.append(head,bar);
    if(panel)row.append(panel.root);
    const note=el('p',b.state==='failed'?'dl-danger':'');
    const subtitles=el('div');
    if(b.subtitles)row.append(subtitles);
    row.append(foot,note);
    function update(value){
      b=value;
      flow.strip(subtitles,b);
      if(b.subtitles && row.dataset.pairStage!==b.subtitles.stage)row.dataset.pairStage=b.subtitles.stage;
      const className='dl-state '+displayState(b);
      if(state.className!==className)state.className=className;
      if(!waiting.has(b.id))state.textContent=flow.state(b)||states[b.state];
      if(b.size||b.state!=='running')bar.value=b.state==='completed'?100:Math.min(99.9,100*b.done/(b.size||1));
      percent.textContent=b.state!=='completed'&&b.size?bar.value.toFixed(1)+'%':'';
      percent.hidden=!percent.textContent;
      info.textContent=b.count+' 个文件 · '+bytes(b.done)+' / '+bytes(b.size)+(b.state==='running'&&!b.bt?' · '+bytes(b.speed)+'/s':'');
      note.hidden=!b.note&&b.state!=='failed';
      note.textContent=b.note||'部分任务建立失败或记录缺失，请查看详情并重新解析。';
      if(panel)panel.render(b,history.get(b.id),tuning);
    }
    const state=head.querySelector('.dl-state');
    function pending(){
      const op=waiting.get(b.id);
      for(const control of buttons.children)control.disabled=!!op;
      row.setAttribute('aria-busy',String(!!op));
      state.textContent=({pause:'暂停中',resume:'正在连接',remove:'移除中',reveal:'正在打开'})[op]||flow.state(b)||states[b.state];
    }
    pending();
    return {row,update,pending};
  }
  function draw(){
    const count=batches.reduce((sum,b)=>sum+Number(displayState(b)==='running'),0);
    const badge=document.getElementById('running-count');
    if(badge.hidden!==!count)badge.hidden=!count;
    if(badge.textContent!==String(count))badge.textContent=count;
    // Keep the global counter and notices current, build rows only when visible.
    if(center.hidden||windowInactive())return;
    if($('count').textContent!==String(batches.length))$('count').textContent=batches.length;
    flow.drawReview(batches,tab==='pending');
    if(tab!=='queue')return;
    const list=batches.filter(b=>!$('state').value||displayState(b)===$('state').value);
    const changed=list.length!==cards.size||list.some(b=>cards.get(b.id)?.row.dataset.state!==b.state);
    const arrive=changed&&!center.hidden?queueTransition(queue):null;
    const top=queue.scrollTop,shown=new Set(list.map(b=>b.id));
    for(const [id,card] of cards)if(!shown.has(id)){card.row.remove();cards.delete(id);}
    if(!list.length){
      if(queue.querySelector('.dl-empty')?.dataset.filtered===String(!!batches.length))return;
      queue.replaceChildren();
      const blank=el('div','dl-empty');
      blank.dataset.filtered=String(!!batches.length);
      const art=el('div','dl-illustration');
      art.setAttribute('aria-hidden','true');
      for(const name of ['link','seed','cloud'])art.append(iconNode(name,'dl-sheet'));
      art.append(iconNode(batches.length?'search':'transfer','dl-pocket'));
      blank.append(art,el('h2','',batches.length?'没有符合条件的任务':'还没有下载任务'),
        el('p','',batches.length?'切换到全部任务查看其他下载。':'粘贴分享链接或拖入种子文件，勾选需要的视频和字幕。'));
      if(batches.length)blank.append(button('查看全部任务','secondary',()=>{$('state').value='';draw();}));
      queue.append(blank);
    }else{
      queue.querySelector('.dl-empty')?.remove();
      for(const [i,b] of list.entries()){
        const key=[b.state,!!b.bt,!!b.completed,b.imported,b.retryable].join('/');
        let card=cards.get(b.id);
        if(card?.key!==key){
          card?.row.remove();card=batchRow(b);card.key=key;cards.set(b.id,card);
        }
        if(queue.children[i]!==card.row)queue.insertBefore(card.row,queue.children[i]||null);
        card.update(b);
      }
    }
    if(queue.scrollTop!==top)queue.scrollTop=top;
    arrive?.();
  }
  async function refresh(force=false){
    const seq=++request,data=await call('list',{refresh:force});
    if(seq<applied)return;
    applied=seq;directory(data.dir);flow.sync(data.subtitlePrefs);
    tuning=data.tuning;indicate();
    const previous=new Map(batches.map(b=>[b.id,b]));batches=data.batches;
    const ids=new Set(batches.map(b=>b.id));
    for(const id of history.keys())if(!ids.has(id))history.delete(id);
    if(!windowInactive()&&!center.hidden){
      for(const b of batches)sample(history,b);
      liveDialog?.();
    }
    draw();
    const initialized=received;received=true;
    for(const b of batches){
      if(!initialized&&b.auto&&b.hasVideo&&b.state!=='completed')automatic.add(b.id);
      const fresh=submitted.delete(b.id),type=noticeOf(b);
      const prior=previous.get(b.id);
      if(initialized&&prior&&b.subtitles?.stage==='undone'&&prior.subtitles?.stage!=='undone'){
        toast('已撤销配对 · '+b.title,{tone:'success',cue:'undo'});
      }
      if(type&&(fresh||initialized&&previous.has(b.id)&&noticeOf(previous.get(b.id))!==type)&&await flow.notice(b)){
        const icon=cards.get(b.id)?.row.querySelector('.dl-mark');
        let visible=false;
        if(icon&&!center.hidden&&tab==='queue'&&!document.querySelector('dialog[open]')){
          const box=icon.getBoundingClientRect(),viewport=queue.getBoundingClientRect();
          if(box.top>=viewport.top&&box.bottom<=viewport.bottom){
            visible=true;completeDownload(icon,cards.get(b.id).row);burst?.(icon);
          }
        }
        if(!visible)requestAnimationFrame(()=>{
          const notice=document.getElementById('toast');
          if(notice&&!notice.hidden&&notice.dataset.tone==='success')
            completeDownload(document.getElementById('toast-symbol'),notice);
        });
      }
      if(b.state!=='completed'||b.subtitles?.active||b.subtitles?.stage==='waiting')continue;
      if(automatic.delete(b.id)&&!store.busy&&!store.summary.folderId&&!document.querySelector('dialog[open]')&&!reading&&!session)await handoff(b,'scan',true);
    }
  }
  const updates=transferRefresh({refresh:run(()=>refresh()),hidden:windowInactive,
    visible:()=>!windowInactive()&&!center.hidden&&(tab==='queue'||!!liveDialog)});
  onWindowVisibility(updates.visibility);
  window.addEventListener('pagehide',updates.dispose,{once:true});
  api.onEvent(type=>{
    if(type==='exit'){message('下载组件已退出，请刷新后继续。',true);automatic.clear();tuning={public:false,shareKiB:0};indicate();history.clear();return;}
    if(type==='captcha'){run(checkCaptcha)();return;}
    updates.event(type);
  });
  document.addEventListener('keydown',e=>{
    if(center.hidden||e.isComposing||document.querySelector('dialog[open]'))return;
    if(e.ctrlKey&&e.key.toLowerCase()==='f'){e.preventDefault();$(tab==='files'?'search':'link').focus();}
    if(e.ctrlKey&&e.key.toLowerCase()==='o'){e.preventDefault();$('seed').click();}
    if(e.key==='F5'){e.preventDefault();if(!e.repeat)run(()=>refresh(true))();}
    if(tab!=='files'||reading||adding||!e.ctrlKey||e.altKey||e.shiftKey||e.target.closest('textarea,select,input:not([type=checkbox]),[contenteditable]'))return;
    if(e.key.toLowerCase()==='z'&&!$('undo').disabled){e.preventDefault();if(!e.repeat)$('undo').click();}
    if(e.key.toLowerCase()==='a'&&!$('all').disabled){
      e.preventDefault();if(!e.repeat&&!$('all').checked)$('all').click();
    }
  });
  run(()=>refresh())();
  return {drop:run(async file=>{show(true);await open('drop',file);})};
}
