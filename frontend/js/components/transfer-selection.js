import {cue} from './feedback-cues.js';
import {el,iconNode} from './icons.js';
import {revealRows,animateOnce} from './interaction.js';

const $=id=>document.getElementById('dl-'+id);
export function bytes(value){
  if(!Number.isFinite(value)||value<0)return '大小未知';
  let i=0;
  while(value>=1024&&i<4){value/=1024;i++;}
  return value.toFixed(i&&value<100?1:0)+' '+['B','KiB','MiB','GiB','TiB'][i];
}
export function episode(name){
  const pattern=/(?:^|[^\da-z])(?:s(\d{1,3})[. _-]*e(?:p)?|第(\d{1,3})季[. _-]*第?|(\d{1,3})x|ep?|第)(\d{1,4})(?:集|话|話)?(?!\d|[. _-]*(?:e\d|[-~+&至]\s*(?:e|第)?\d{1,3}(?!\d)))/gi;
  const matches=[...name.matchAll(pattern)];
  if(matches.length!==1||/(?:e|第)\d+[. _-]*(?:e\d|[-~+&至]\s*(?:e|第)?\d{1,3}(?!\d))/i.test(name))return null;
  const [,s,season,x,e]=matches[0];
  return (Number(s||season||x)||'?')+'x'+Number(e);
}
const names={Hans:'简中',Hant:'繁中',zh:'中文',en:'英语',ja:'日语',ko:'韩语',unknown:'未知'};
export function languages(name){
  const tags=[];
  const has=pattern=>new RegExp('(?:^|[^a-z])(?:'+pattern+')(?![a-z])','i').test(name);
  if(has('chs|sc|zh[._-]?(?:hans|cn|sg)|hans|简[中体英]?|簡[中體英]?'))tags.push('Hans');
  if(has('cht|tc|zh[._-]?(?:hant|tw|hk)|hant|繁[中体體英]?'))tags.push('Hant');
  if(!tags.length&&has('chi|zho|zh|中文|中英'))tags.push('zh');
  if(has('eng|en|english|英文|英语|[简簡繁中]英'))tags.push('en');
  if(has('ja|jp|jpn|日语|日文'))tags.push('ja');
  if(has('ko|kr|kor|韩语|韩文'))tags.push('ko');
  return tags.length?tags:['unknown'];
}
function groups(rows){
  const map=new Map();
  for(const row of rows){
    const ep=episode(row.name);
    if(!ep)continue;
    if(!map.has(ep))map.set(ep,[]);
    map.get(ep).push(row);
  }
  return map;
}
export function missingFiles(files,local,lang){
  const library=groups(local), found=[];
  const videos=groups(files.filter(f=>f.kind==='video'));
  for(const [ep,items] of videos)if(!library.has(ep)&&items.length===1)found.push(items[0]);
  const subs=groups(files.filter(f=>f.kind==='subtitle'));
  for(const [ep,items] of subs){
    const rows=library.get(ep);
    if(rows?.length!==1||rows[0].skip||items.length!==1)continue;
    const row=rows[0], tags=row.tags;
    const known=lang==='zh'?tags.some(t=>['zh','Hans','Hant'].includes(t)):tags.includes(lang);
    if(lang&&lang!=='unknown'?!known:!row.covered)found.push(items[0]);
  }
  return found;
}

// The anchor is a stable file key, never a row index from a previous filter.
export function selectRange(selected,visible,anchor,key,on){
  const here=visible.findIndex(f=>f.key===key);
  if(here<0)return;
  let start=anchor==null?-1:visible.findIndex(f=>f.key===anchor);
  if(start<0)start=here;
  for(let i=Math.min(here,start);i<=Math.max(here,start);i++){
    if(on)selected.add(visible[i].key);else selected.delete(visible[i].key);
  }
}

export function selection({adapter,store,run,message,submit}){
  $('undo').title='撤回上一次勾选变更  Ctrl+Z';
  $('undo').setAttribute('aria-keyshortcuts','Control+Z');
  $('all').setAttribute('aria-keyshortcuts','Control+A');
  $('all').parentElement.title='全选当前筛选范围内的所有文件  Ctrl+A';
  let files=[],visible=[],page=0,anchor=null,previous=null,version=0;
  const selected=new Set(), pageSize=80;
  const {compare}=new Intl.Collator('zh-CN',{numeric:true});
  function edit(apply){
    const before=new Set(selected);
    apply();
    if(before.size!==selected.size||[...before].some(key=>!selected.has(key))){
      previous=before;version++;cue('select');
    }
    if($('kind').value==='selected'){
      const host=$('files'),top=host.scrollTop,current=[...host.querySelectorAll('input')].indexOf(document.activeElement);
      filter(false);host.scrollTop=top;
      if(current>=0){
        const inputs=host.querySelectorAll('input');
        (inputs[Math.min(current,inputs.length-1)]||$('undo')).focus({preventScroll:true});
      }
    }else update();
  }
  function update(){
    const chosen=files.filter(f=>selected.has(f.key));
    const n=visible.reduce((sum,f)=>sum+Number(selected.has(f.key)),0);
    $('all').disabled=!visible.length;
    $('all').checked=!!n&&n===visible.length;
    $('all').indeterminate=n>0&&n<visible.length;
    const hidden=selected.size-n;
    $('selection').textContent='已选 '+chosen.length+' 项 · '+bytes(chosen.reduce((s,f)=>s+Math.max(0,f.size||0),0))+(hidden?' ｜ 含 '+hidden+' 个隐藏项':'');
    $('add').disabled=!chosen.length||chosen.length>1000;
    $('add').title=chosen.length>1000?'每批最多 1,000 项，请减少勾选':!chosen.length?'请先勾选要下载的文件':'下载所有勾选项，包括筛选隐藏的项目';
    $('selection').classList.toggle('dl-danger',chosen.length>1000);
    if(chosen.length>1000)$('selection').textContent+=' · 超出单批 1,000 项上限';
    const withVideo=chosen.some(f=>f.kind==='video'),pair=withVideo&&$('auto-subs').checked;
    $('auto-wrap').hidden=!withVideo;
    $('auto-wrap').title=store.summary.folderId?'记住偏好。当前工作台已有目录时不会自动切换。':'记住偏好，视频下载完成后在空闲工作台中扫描。';
    $('video-only').disabled=!visible.some(f=>f.kind==='video');
    $('video-only').title='清空勾选，只选当前筛选结果中的视频（含其他页）';
    $('sub-note').hidden=!pair;
    if($('add').getAttribute('aria-busy')!=='true')$('add-name').textContent=pair?'下载并配字幕':'开始下载';
    $('match').disabled=!chosen.some(f=>f.kind==='video'&&episode(f.name));
    $('match').title=$('match').disabled?'先勾选带有季集编号的视频':'按已选视频的季集编号补选同集字幕';
    $('clear').disabled=!selected.size;
    $('undo').disabled=!previous;
    $('gap').disabled=!store.summary.scanId||store.busy;
    $('gap').title=$('gap').disabled?'请先在工作台扫描本地视频':'以筛选结果为准，按季集编号补选本地缺少的视频或字幕，跳过重复版本';
    let painted=0;
    for(const box of $('files').querySelectorAll('input')){
      const on=selected.has(+box.value);
      if(box.checked!==on&&painted++<8)animateOnce(box,[{scale:'.76'},{scale:'1.08'},{scale:'1'}],{duration:210});
      box.checked=on;
    }
  }
  function filter(reset=true){
    anchor=null;version++;
    const q=$('search').value.toLowerCase().trim(),kind=$('kind').value,lang=$('lang').value;
    visible=files.filter(f=>{
      if(q&&!(f.folder+'/'+f.name).toLowerCase().includes(q))return false;
      if(kind==='selected'?!selected.has(f.key):kind&&f.kind!==kind)return false;
      return !lang||f.kind==='subtitle'&&(f.tags.includes(lang)||lang==='zh'&&f.tags.some(t=>['Hans','Hant'].includes(t)));
    });
    page=reset?0:Math.min(page,Math.max(0,Math.ceil(visible.length/pageSize)-1));
    render();
  }
  function render(direction=0){
    const pages=Math.max(1,Math.ceil(visible.length/pageSize));
    $('prev').disabled=!page;$('next').disabled=page+1>=pages;
    $('page').textContent=(page+1)+' / '+pages;
    $('hits').textContent=visible.length+' 项';
    const host=$('files');host.replaceChildren();host.scrollTop=0;
    if(!visible.length)host.append(el('p','dl-blank',files.length?'没有符合条件的文件，请调整筛选。':'未发现支持的视频、字幕或压缩包。'));
    let folder='';
    for(const f of visible.slice(page*pageSize,(page+1)*pageSize)){
      if(folder!==f.folder&&f.folder!=='.'){
        const head=el('div','dl-directory');head.append(iconNode('folder'),el('span','dl-grow',f.folder));head.title=f.folder;host.append(head);
      }
      folder=f.folder;
      const row=el('label','dl-file'),box=el('input');
      box.type='checkbox';box.value=f.key;box.checked=selected.has(f.key);
      let shift=false;
      box.onclick=event=>{shift=event.shiftKey;};
      box.onchange=()=>{
        const last=shift?anchor:null;
        anchor=f.key;
        edit(()=>selectRange(selected,visible,last,f.key,box.checked));
        shift=false;
      };
      row.title=f.name;
      row.append(box,iconNode(({video:'video',subtitle:'brand',archive:'seed'})[f.kind]),el('span','dl-grow',f.name),
        el('small','',f.kind==='subtitle'?f.tags.map(t=>names[t]).join(' / '):f.kind==='video'?'视频':'压缩包'),el('small','dl-size',bytes(f.size)));
      host.append(row);
    }
    update();
    if(direction)revealRows(host,'.dl-file',direction*12);
  }
  function include(items){
    const before=selected.size;
    anchor=null;
    edit(()=>{for(const f of items)selected.add(f.key);});
    message('新增勾选 '+(selected.size-before)+' 项。仅按文件名和集数推断，请核对剧名、季数和版本。');
  }
  $('gap').onclick=run(async()=>{
    const local=[],context=store.params(),before=files,token=version;
    while(true){
      const result=await adapter.request('transfer.inventory',{...context,offset:local.length,limit:20});
      if(files!==before)return;
      if(token!==version){message('筛选或勾选已变化，请重新补选缺集。');return;}
      local.push(...result.entries);
      if(local.length>=result.total)break;
      if(!result.entries.length)throw Error('未能完整读取本地视频。');
    }
    include(missingFiles(visible,local,$('lang').value));
  });
  $('match').onclick=()=>{
    const matched=groups(files.filter(f=>f.kind==='video'&&selected.has(f.key)));
    const lang=$('lang').value;
    include(files.filter(f=>f.kind==='subtitle'&&matched.has(episode(f.name))&&(!lang||f.tags.includes(lang)||lang==='zh'&&f.tags.some(t=>['Hans','Hant'].includes(t)))));
  };
  $('all').onchange=()=>{anchor=null;edit(()=>{for(const f of visible)$('all').checked?selected.add(f.key):selected.delete(f.key);});};
  $('clear').onclick=()=>{anchor=null;edit(()=>selected.clear());};
  $('video-only').onclick=()=>{
    anchor=null;
    edit(()=>{selected.clear();for(const f of visible)if(f.kind==='video')selected.add(f.key);});
    message('已选 '+selected.size+' 个视频，其他勾选已清空。');
  };
  $('auto-subs').addEventListener('change',update);
  $('auto-subs').addEventListener('sync',update);
  $('undo').onclick=()=>{
    if(!previous)return;
    selected.clear();for(const key of previous)selected.add(key);
    previous=null;anchor=null;version++;
    if($('kind').value==='selected')filter(false);else update();
    cue('undo',$('undo'));message('已撤回上一次勾选变更。');
  };
  $('prev').onclick=()=>{page--;render(-1);};$('next').onclick=()=>{page++;render(1);};
  $('search').oninput=()=>filter();$('kind').onchange=$('lang').onchange=()=>filter();
  $('add').onclick=run(()=>submit([...selected],!$('auto-wrap').hidden&&$('auto').checked));
  store.addEventListener('change',()=>{if(files.length)update();});
  return entries=>{
    files=entries.sort((a,b)=>compare(a.folder,b.folder)||compare(a.name,b.name));
    for(const file of files)file.tags=languages(file.name);
    previous=null;selected.clear();
    if(files.length===1)selected.add(files[0].key);
    else if($('auto-subs').checked){
      const videos=files.filter(f=>f.kind==='video');
      if(videos.length===1)selected.add(videos[0].key);
    }
    $('search').value=$('kind').value=$('lang').value='';
    filter();
  };
}
