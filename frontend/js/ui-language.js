import {messages} from './i18n-en.js';
import {iconNode} from './components/icons.js';

// Match complete UI captions and known templates. User input and provider pages
// are outside this layer. Values used by filters and IPC remain unchanged.
const countLabels=new Map([
  ['个文件夹',['folder','folders']],['个视频',['video','videos']],['份字幕',['subtitle','subtitles']],['份关联字幕',['linked subtitle','linked subtitles']],
  ['项待确认',['to review','to review']],['项冲突',['conflict','conflicts']],['份已下载字幕',['downloaded subtitle','downloaded subtitles']],
  ['项',['item','items']],['个内嵌已满足',['embedded match','embedded matches']],['个视频内嵌字幕已满足',['embedded match','embedded matches']],
  ['个下载任务',['download','downloads']],['个文件',['file','files']],['个隐藏项',['hidden item','hidden items']],
  ['份候选',['candidate','candidates']],['条记录',['record','records']],['条对白',['line','lines']],['轨',['track','tracks']],
  ['项已完成',['completed','completed']],['项待继续',['to resume','to resume']],['份字幕待撤销',['subtitle to undo','subtitles to undo']],
  ['份字幕可整理',['subtitle ready','subtitles ready']],['个视频未匹配',['unmatched video','unmatched videos']],
  ['个已满足',['complete','complete']],['个有缺失',['missing subtitles','missing subtitles']],
  ['个待核对',['to review','to review']],['个升级候选',['upgrade candidate','upgrade candidates']]
]);
const matchFields={'年份':'Year','季数':'Season','集数':'Episode','播出日期':'Air date','特别篇':'Special','片源':'Source','发行组':'Release group'};
function caption(s){
  if(Object.hasOwn(messages,s))return messages[s];
  if(!/[\u3400-\u9fff]/.test(s))return s;
  let m;
  if((m=s.match(/^上次检查 (.+)$/)))return 'Checked '+m[1];
  if((m=s.match(/^(\d+) 组重复文件$/)))return m[1]+(m[1]==='1'?' duplicate group':' duplicate groups');
  if((m=s.match(/^已检查 (\d+) 个$/)))return m[1]+' checked';
  if((m=s.match(/^跳过 (\d+) 个$/)))return m[1]+' skipped';
  if(s.startsWith('Electron HDR：'))return 'Electron HDR: '+caption(s.slice('Electron HDR：'.length));
  if((m=s.match(/^(视频名称|匹配度)，(.+)$/)))return caption(m[1])+'. '+caption(m[2]);
  if((m=s.match(/^移除(.+)字幕关联$/)))return 'Unlink '+caption(m[1])+' subtitles';
  if((m=s.match(/^已选 (\d+) \/ (\d+)$/)))return m[1]+' of '+m[2]+' selected';
  if((m=s.match(/^已选 ([\d,]+) 项$/)))return m[1]+' selected';
  if((m=s.match(/^已选 (\d+) 个视频，其他勾选已清空。$/)))return 'Selected videos: '+m[1]+'. Cleared other selections.';
  if((m=s.match(/^(.+) ｜ 含 (\d+) 个隐藏项$/)))return m[1]+' · '+m[2]+' hidden';
  if((m=s.match(/^调整需求 · (.+)$/)))return 'Preferences · '+m[1].split('、').map(caption).join(', ');
  if((m=s.match(/^打开(字幕暂存|音频分析|种子元数据|界面资源)目录$/)))return 'Open '+caption(m[1]).toLowerCase()+' folder';
  if((m=s.match(/^(共|已统计) ([\d.]+ (?:[KMGT]i)?B)(?:  ·  受保护 (.+))?$/)))return caption(m[1])+' '+m[2]+(m[3]?' · '+m[3]+' protected':'');
  if((m=s.match(/^已保留 ([\d.]+ (?:[KMGT]i)?B) · (.+)$/)))return m[1]+' kept · '+caption(m[2]);
  if((m=s.match(/^已清理 ([\d.]+ (?:[KMGT]i)?B)(?:，跳过 (\d+) 项)?(?:。(.+))?$/)))return 'Cleared '+m[1]+(m[2]?', skipped '+m[2]:'')+(m[3]?'. '+caption(m[3]):'');
  if(/^(字幕暂存|音频分析|种子元数据|界面资源) [\d.]+ (?:[KMGT]i)?B/.test(s))return s.replace(/字幕暂存|音频分析|种子元数据|界面资源/g,caption).replaceAll('、',', ');
  if((m=s.match(/^(\d+ 个升级候选)。达到读取限额，未检查部分保持待核对。$/)))return caption(m[1])+'. Read limit reached. Unchecked files need review.';
  if((m=s.match(/^内嵌字幕符合“(.+)”，已通过，无需外挂字幕。$/)))return 'An embedded track matches “'+caption(m[1])+'”. No external subtitles needed.';
  if((m=s.match(/^同版分组候选 (\d+)$/)))return 'Release candidate '+m[1];
  if((m=s.match(/^(年份|季数|集数|播出日期|特别篇|片源|发行组)(一致|不一致|缺少一侧标记|仅有一侧标记|不同，时间轴需留意)$/))){
    const field=matchFields[m[1]];
    if(m[2]==='一致')return field+' matches';
    if(m[2]==='不一致')return field+' mismatch';
    if(m[2]==='不同，时间轴需留意')return field+' differs. Check timing.';
    return field+' specified in one filename only';
  }
  if((m=s.match(/^匹配分 ([\d.]+)$/)))return 'Match score '+m[1];
  if(/^(视频|字幕)侧差距 /.test(s))return s.replace(/(视频侧差距|字幕侧差距) ([+-]?[\d.]+) 分/g,(_,label,score)=>caption(label)+' '+score+' pts');
  if((m=s.match(/^已导入 (\d+) 份字幕候选，请核对片源和时间轴$/)))return 'Imported candidates: '+m[1]+'. Check the release and timing.';
  if((m=s.match(/^已导入 (\d+) 份下载 · (\d+) 个匹配待确认；多个候选请人工选择$/)))return 'Imported downloads: '+m[1]+'. Matches to confirm: '+m[2]+'. Choose between candidates manually.';
  if((m=s.match(/^([\d,]+)\s*(.+)$/))&&countLabels.has(m[2]))return m[1]+' '+countLabels.get(m[2])[Number(m[1])===1?0:1];
  if((m=s.match(/^([\d,]+) \/ ([\d,]+) 个视频$/)))return m[1]+' / '+m[2]+(m[2]==='1'?' video':' videos');
  if((m=s.match(/^第 (\d+) \/ (\d+) 页$/)))return 'Page '+m[1]+' / '+m[2];
  if((m=s.match(/^继续上次 (\d+) 项下载队列$/)))return 'Resume queue ('+m[1]+')';
  if((m=s.match(/^已下载 (\d+) 份$/)))return m[1]+' downloaded';
  if((m=s.match(/^匹配 (S\d+E\d+)$/)))return 'Match '+m[1];
  if((m=s.match(/^(\d+) 集$/)))return m[1]+(m[1]==='1'?' episode':' episodes');
  if((m=s.match(/^已按季集匹配 (\d+) 集，请核对后确认。$/)))return 'Episodes matched: '+m[1]+'. Review before applying.';
  if((m=s.match(/^可选 (\d+) 份已下载字幕$/)))return 'Available downloads: '+m[1];
  if((m=s.match(/^暂存中有 (\d+) 份候选，请核对片源和时间轴$/)))return 'Inbox candidates: '+m[1]+'. Check the release and timing.';
  if((m=s.match(/^候选 (\d+)$/)))return 'Candidate '+m[1];
  if((m=s.match(/^有 (\d+) 个文件任务待核对；不会自动继续。$/)))return m[1]+' file tasks need review. Resume them manually.';
  if((m=s.match(/^上次有 (\d+) 个字幕查找中断，未自动重试。请重新查找。$/)))return 'Interrupted searches: '+m[1]+'. Search again when ready.';
  if((m=s.match(/^匹配到 (.+)，确认整理前不会写入文件$/)))return 'Match to '+m[1]+'. Files stay unchanged until you confirm.';
  if((m=s.match(/^单份(SUP 图形字幕|文件)超过 (\d+) MiB/)))return 'This '+(m[1]==='文件'?'file':'SUP subtitle')+' exceeds the '+m[2]+' MiB limit. Choose a smaller version.';
  if((m=s.match(/^(ZIP 字幕总大小|压缩包展开大小|本批字幕)超过\s*(\d+) MiB/)))return 'This batch exceeds '+m[2]+' MiB. Choose a smaller batch.';
  if((m=s.match(/^字幕文件过大或本批下载超过 (\d+) MiB/)))return 'An individual file is too large or this batch exceeds '+m[1]+' MiB.';
  if((m=s.match(/^下载为空或超出 (\d+) MiB/)))return 'Empty download or larger than '+m[1]+' MiB.';
  if((m=s.match(/^剩余字幕缓存空间不足（总上限 (\d+) MiB）/)))return 'Subtitle cache limit: '+m[1]+' MiB. Free unused space first.';
  if((m=s.match(/^磁盘空间不足，处理字幕后至少需保留 (\d+) MiB/)))return 'Keep at least '+m[1]+' MiB of disk space free after processing.';
  if((m=s.match(/^文件超过 (\d+) MiB，未完整检查$/)))return 'File exceeds '+m[1]+' MiB. Check incomplete.';
  if((m=s.match(/^.*(?:超过该格式的|单份下载上限为)\s*(\d+) MiB/)))return 'File limit for this format: '+m[1]+' MiB.';
  if((m=s.match(/^当前要求：(.+) · 可在扫描选项中调整$/)))return 'Preference: '+caption(m[1])+'. Change in Scan options.';
  if((m=s.match(/^内嵌语言不符合“(.+)”，继续匹配外挂字幕。$/)))return 'No embedded track matches '+caption(m[1])+'. Checking external subtitles.';
  if((m=s.match(/^(.+) 分$/))&&/^\d/.test(m[1]))return m[1]+' pts';
  if((m=s.match(/^(\d+) ?(秒|分钟|小时|天)前?$/)))return m[1]+' '+messages[m[2]]+(s.endsWith('前')?' ago':'');
  // These templates have a literal filename, folder or title after the prefix.
  for(const [prefix,en] of Object.entries({'保存到 ':'Save to ','名称识别 · ':'Title · ','原位置：':'From: ','目标位置：':'To: ',
    '识别来源 · 文件名 / ':'Source · Filename / ','更改默认下载文件夹，重启保留 · ':'Change default download folder · '})){
    if(s.startsWith(prefix))return en+s.slice(prefix.length).replace(/；仅供核对$/,' · For reference');
  }
  if(s.includes(' · '))return s.split(' · ').map(caption).join(' · ');
  return s;
}
export function english(source){
  const s=source.trim();
  return !s||!/[\u3400-\u9fff]/.test(s)?source:source.replace(s,()=>caption(s));
}

const attrs=['aria-label','aria-description','title','placeholder','alt','aria-valuetext'];
const excluded='script,style,svg,code,pre,textarea,[contenteditable],[translate=no],.file-name,.detail-video,.target-block>p,.needs-row>h3,.embedded-track>p,.subtitle-detail>p,.dl-filename,#dl-title,#tasks option,#downloads article>p,#candidates article>p,.quality-excerpt';
const originals=new WeakMap();
let current;
function localize(node,key,raw,write){
  const existing=originals.get(node);
  const old=existing?.get(key);
  const source=old&&old.rendered===raw?old.source:raw;
  let next=current==='en'?english(source):source;
  // Resolve the singular before comparing, so our own mutation is idempotent.
  if(current==='en'&&key==='text'&&node.previousSibling?.textContent==='1'&&node.parentElement?.closest('#overview')){
    next=next.replace(/^(\s*)videos(\s*)$/,'$1video$2').replace(/^(\s*)linked subtitles(\s*)$/,'$1linked subtitle$2').replace(/^(\s*)embedded matches(\s*)$/,'$1embedded match$2');
  }
  if(next===raw){
    if(old&&old.rendered!==raw)existing.delete(key);
    return;
  }
  if(current==='en'){
    const saved=existing||new Map();saved.set(key,{source,rendered:next});originals.set(node,saved);
  }else existing?.delete(key);
  write(next);
}
function refresh(node){
  if(node.nodeType===Node.TEXT_NODE){
    const parent=node.parentElement;
    if(!parent||!node.data.trim()||parent.closest(excluded))return;
    if(parent.id==='folder-path'&&parent.title)return;
    if(parent.tagName==='OPTION'&&!parent.hasAttribute('value'))parent.value=parent.textContent;
    localize(node,'text',node.data,s=>{node.data=s;});
  }else if(node.nodeType===Node.ELEMENT_NODE){
    if(node.closest(excluded))return;
    for(const key of attrs){
      if(node.hasAttribute(key))localize(node,key,node.getAttribute(key),s=>node.setAttribute(key,s));
    }
  }
}
function visit(root){
  refresh(root);
  if(root.nodeType!==Node.ELEMENT_NODE||root.matches(excluded))return;
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT);
  while(walker.nextNode())refresh(walker.currentNode);
}
function install(){
  const online=globalThis.yingxuOnline,host=globalThis.yingxuHost?.appearance;
  const container=document.querySelector('.chrome-actions,.online-title');
  if(!container||(!host&&!online))return;
  const toggle=document.createElement('button');
  toggle.type='button';toggle.id='ui-language';toggle.setAttribute('translate','no');
  const label=document.createElement('span');
  toggle.append(iconNode('globe'),label);
  if(online)container.append(toggle);else container.prepend(toggle);
  const observer=new MutationObserver(records=>{
    for(const record of records){
      if(record.type==='childList'){
        for(const added of record.addedNodes)if(added.isConnected)visit(added);
      }else if(record.target.isConnected)refresh(record.target);
    }
  });
  function apply(state){
    const lang=state?.uiLanguage==='en'?'en':'zh-CN';
    if(current===lang)return;
    observer.disconnect();
    const previous=current;current=lang;
    document.documentElement.lang=lang;
    const en=lang==='en';
    label.textContent=en?'简体中文':'English';
    toggle.lang=en?'zh-CN':'en';
    toggle.title=en?'切换到简体中文':'Switch to English';
    toggle.setAttribute('aria-label',toggle.title);
    if(previous||en)visit(document.documentElement);
    if(en)observer.observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:attrs});
    window.dispatchEvent(new Event('resize'));
  }
  const unsubscribe=online?online.onAppearance(apply):host.subscribe(apply);
  apply(globalThis.__yingxuAppearance);
  (online?online.appearance():host.getState()).then(apply).catch(()=>{});
  toggle.addEventListener('click',async()=>{
    const uiLanguage=current==='en'?'zh-CN':'en';
    toggle.disabled=true;
    try{
      const result=await (online?online.setLanguage(uiLanguage):host.update({uiLanguage}));
      if(!result.ok)throw Error('SAVE_FAILED');
      apply(result.state);
    }catch{
      toggle.title=current==='en'?'Could not save the language. Try again.':'未能保存界面语言，请重试。';
      label.textContent=current==='en'?'Retry':'重试';
    }finally{toggle.disabled=false;}
  });
  window.addEventListener('pagehide',()=>{observer.disconnect();unsubscribe?.();},{once:true});
}
if(typeof document!=='undefined')install();
