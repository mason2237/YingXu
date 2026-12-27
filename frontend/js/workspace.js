import {WorkspaceStore} from './store.js';
import {VirtualFileList, ROW_HEIGHT} from './components/file-list.js';
import {renderInspector} from './components/inspector.js';
import {Effects} from './components/upstream-effects.js';
import {icons, el, icon, iconNode} from './components/icons.js';
import {perform,revealRows,animateOnce} from './components/interaction.js';
import {bindKeyboardFocus} from '../vendor/design-systems/lens/focus.js';
import {appearance, bindThemeControls} from './appearance.js';
import {WorkspaceFeedback, InspectorDrawer} from './components/workspace-feedback.js';
import {prepareLocalWorkspace, LocalWorkspace} from './components/local-workspace.js';
import {applyPrototypeMode} from './components/prototype-mode.js';
import {SubtitleQuality} from './components/subtitle-quality.js';
import {mountIdentity} from './components/media-identity.js';
import {mountSync} from './components/subtitle-sync.js';
import {mountSoftwareUpdates} from './components/software-updates.js';
import {mountTransfers} from './components/transfer-center.js';
import {mountStudio} from './components/studio.js';
import {mountFeedback,cue,accent} from './components/feedback-cues.js';
import {mountCache} from './components/cache-panel.js';

const $ = id => document.getElementById(id);
const {LocalAdapter} = await import('./local-adapter.js');
const {LocalWorkspaceDialogs} = await import('./components/local-dialogs.js');
prepareLocalWorkspace();
icons(); bindKeyboardFocus(); bindThemeControls();
const adapter = new LocalAdapter(), store = new WorkspaceStore(adapter);
const quality = new SubtitleQuality((action,params)=>adapter.request(action,params),cue);
const mountQuality=(host,sub)=>{const context=store.params({rowId:store.details.rowId,subtitleId:sub.subtitleId});const reportHost=el('div','quality-report');host.append(reportHost);quality.mount(reportHost,{scope:'review',...context});mountSync(host,{context,request:(a,p)=>adapter.request(a,p),refresh:()=>load('restore')});};
const electronHost = globalThis.yingxuHost;
if (electronHost?.kind === 'electron' && !electronHost.prototype) {
  const unsubscribe = electronHost.workspace.onNativeUi(identifier => {
    if (identifier === 'history-button' || identifier === 'appearance-button') document.getElementById(identifier)?.click();
  });
  window.addEventListener('pagehide', unsubscribe, {once:true});
  let depth = 0;
  const clearDrop = () => {depth = 0;document.documentElement.dataset.dragFolder = 'false';};
  window.addEventListener('dragenter', event => {
    if (event.dataTransfer?.types.includes('Files')) {event.preventDefault();depth++;document.documentElement.dataset.dragFolder = 'true';}
  });
  window.addEventListener('dragleave', () => {if (--depth <= 0) clearDrop();});
  window.addEventListener('dragover', event => {if (event.dataTransfer?.types.includes('Files')) {event.preventDefault();event.dataTransfer.dropEffect = 'copy';}});
  window.addEventListener('drop', async event => {
    event.preventDefault();clearDrop();
    if (store.busy) {toast('当前任务尚未结束，请稍候。',{tone:'error'});return;}
    const files = event.dataTransfer?.files;
    if (!files?.length || files.length > 128) {toast('请一次拖入 1 到 128 个文件夹。',{tone:'error'});return;}
    if(document.querySelector('dialog[open]'))return;
    if(transfers && files.length===1 && /\.torrent$/i.test(files[0].name)){transfers.drop(files[0]);return;}
    if(transfers && document.body.dataset.page==='downloads'){toast('请拖入 .torrent 文件。扫描目录请切换到字幕工作台。');return;}
    try {
      if(files.length===1) await electronHost.workspace.drop(files[0]);
      else await electronHost.workspace.dropMany(Array.from(files));
    }
    catch {toast('未能读取该文件夹，请使用“选择文件夹”。',{tone:'error'});}
  });
}
const effects = new Effects($('glass-toolbar'), $('particles'));
const feedback = new WorkspaceFeedback(effects), drawer = new InspectorDrawer(effects);
document.addEventListener('yingxu:workspace-change',()=>feedback.notice.hide({immediate:true}));
const list = new VirtualFileList(store, $('file-list'), $('list-spacer'), $('list-items'));
let searchTimer, composing = false, lastScenario = 'scan',localWorkspace = null;
function toast(message, options) {
  feedback.toast(message, options);
  const key=options?.cue??(options?.tone==='error'?'error':options?.tone==='success'?'save':null);
  if(key)cue(key,$('toast-symbol'));
}
appearance.addEventListener('error', event => toast(event.detail,{tone:'error'}));
async function copyName(_text,fileId) {
  try {await adapter.request('file.copyName',{fileId});toast('视频名称已复制',{tone:'success'});}
  catch (error) {toast(error.message,{tone:'error'});}
}
async function mutate(action, params = {}) {
  const changed=params.rowId||store.selectedId;
  try {
    await store.mutate(action, params);
    const key=['review.confirm','review.assign'].includes(action)?'match':action==='review.remove'?'undo':'select';
    // Wait for the virtual list to commit the updated order; never highlight
    // another video when the current filter removes the changed row.
    if (changed) requestAnimationFrame(()=>{
      const row=$('row-'+changed);
      if(row?.getAttribute('aria-selected')!=='true')return;
      accent(key,row.querySelector('.file-icon'));
      if(key==='match'){
        animateOnce(row.querySelector('.score-meter i'),[{scale:'.1 1'},{scale:'1 1'}],{duration:380});
        animateOnce(row.querySelector('.badge'),[{scale:'.91',opacity:.4},{scale:'1.06',opacity:1},{scale:'1'}],{delay:125,duration:310});
      }
    });
    toast(action === 'review.confirm' ? '已确认匹配，文件尚未修改' : action === 'review.assign' ? '已更换字幕，请核对后确认' : action === 'review.remove' ? '已移除关联，保留原文件' : params.skipped ? '已跳过此视频' : '已恢复审阅',{tone:'success',cue:key});
  }
  catch (error) {toast(error.message,{tone:'error'}); throw error;}
}
const dialogs = new LocalWorkspaceDialogs(store, effects, {load: scenario => load(scenario), toast, mutate, feedback});
function renderDetails() {
  const previewAfter=store.summary.subtitleCount===1&&store.details?.subtitles[0]?.imported===true;
  const confirm=async()=>{
    if(!previewAfter)return mutate('review.confirm').catch(()=>{});
    try{
      await store.mutate('review.confirm');
      if(store.summary.subtitleCount===1)await dialogs.preview();
    }catch(error){toast(error.message,{tone:'error'});}
  };
  renderInspector($('inspector-content'), store.details, {confirm,previewAfter,error:store.detailsError,retry:() => store.select(store.selectedId),mutate: (action, params) => mutate(action, params).catch(() => {}), candidates: () => dialogs.candidates().catch(error => toast(error.message,{tone:'error'})), copy: copyName,reveal:fileId => adapter.request('file.reveal',{fileId}).catch(error => toast(error.message,{tone:'error'})), online:rowId => localWorkspace?.openSubtitles(rowId), actionsHost: $('inspector-actions'),quality:mountQuality});
  mountIdentityHandler();
  applyPrototypeMode(adapter.state);
}
function mountIdentityHandler(){if(store.details&&!store.detailsError)mountIdentity($('inspector-content'),{request:(a,p)=>adapter.request(a,p),context:store.params({rowId:store.details.rowId}),refresh:()=>load('restore')});}
function updateSummary() {
  const {counts = {}, subtitleCount = 0} = store.summary;
  $('overview').replaceChildren();
  for (const [value, label, symbol, attention] of [[counts.all || 0,'个视频','video'], [subtitleCount,'份关联字幕','brand'], [counts['需确认'] || 0,'项待确认','alert',true]]) {const part = el('span', attention ? 'attention' : ''); part.append(iconNode(symbol),el('strong', '', value.toLocaleString()), document.createTextNode(label)); $('overview').append(part);}
  if (store.summary.embeddedSatisfiedCount) {const part = el('span','');part.append(iconNode('check'),el('strong','',store.summary.embeddedSatisfiedCount.toLocaleString()),document.createTextNode('个内嵌已满足'));$('overview').append(part);}
  for (const [id, state] of [['count-all','all'], ['count-ready','待整理'], ['count-review','需确认'], ['count-unmatched','未匹配']]) $(id).textContent = counts[state] || 0;
  const folder = adapter.state?.summary || store.summary;
  document.body.dataset.welcome=String(Boolean(transfers && !folder.folderId && !store.error));
  const multiple = folder.folderCount > 1;
  const caption = multiple ? folder.folderPreview : folder.displayPath;
  $('folder-path').title = caption || '';
  $('folder-path').textContent = caption || '可同时拖入多个文件夹';
  $('folder-name').setAttribute('translate',folder.folderId && !multiple ? 'no' : 'yes');
  $('folder-name').textContent = multiple ? folder.folderCount + ' 个文件夹' : folder.folderName || '选择包含视频与字幕的文件夹';
  $('preview-count').textContent = subtitleCount;
  $('preview-button').disabled = store.busy || Boolean(store.error) || !subtitleCount;
  $('scan-button').disabled = store.busy || !folder.folderId; $('dataset-button').disabled = store.busy;
  for (const control of document.querySelectorAll('.collection-tools input,.collection-tools button,.collection-tools select,.list-heading button,.list-heading select')) control.disabled = store.busy;
  $('inspector').inert = store.busy;
  $('file-list').setAttribute('aria-busy',String(store.busy));
  for(const key of ['name','score']){
    const control=$('sort-'+key), selected=key===store.filters.sortKey;
    const up=store.filters.sortDir==='asc';
    const marker=control.querySelector('[data-icon]'),symbol=selected?(up?'sortUp':'sortDown'):'sort';
    control.setAttribute('aria-pressed',String(selected));
    control.title=(selected?(up?'当前升序，点击改为降序':'当前降序，点击改为升序'):'点击升序排列');
    control.setAttribute('aria-label',(key==='name'?'视频名称':'匹配度')+'，'+control.title);
    if(marker.dataset.icon!==symbol){marker.dataset.icon=symbol;marker.innerHTML=icon(symbol);}
  }
  $('list-count').textContent = `${store.view.total.toLocaleString()} / ${(counts.all || 0).toLocaleString()} 个视频`;
  $('footer-status').textContent = store.error ? '读取失败，请检查目录后重新扫描' : store.loading ? '正在处理本地任务…' : !folder.folderId ? '选择文件夹，开始扫描' : folder.needsScan ? folder.finished ? '本批整理已结束，重新扫描可核对文件' : '选项已更新，请重新扫描' : `${counts['需确认'] || 0} 项待确认 · ${counts['存在冲突'] || 0} 项冲突`;
  if (!store.error && !store.loading && !folder.needsScan && folder.embeddedSatisfiedCount) $('footer-status').textContent = `${folder.embeddedSatisfiedCount} 个视频内嵌字幕已满足 · ${counts['需确认'] || 0} 项待确认`;
  if (!store.error && !store.busy && store.detailsError) $('footer-status').textContent = '扫描结果已保留 · 当前详情未载入，可重试或选择其他视频';
  $('search-input').value = store.filters.search;
  $('file-type').value = store.filters.fileType;
  document.querySelectorAll('[data-filter]').forEach(button => {const chosen = button.dataset.filter === store.filters.status; button.classList.toggle('selected', chosen); button.setAttribute('aria-pressed', chosen);});
  effects.syncFilter(store.filters.status);
  $('extra-filter').value = ['存在冲突','已跳过','已符合'].includes(store.filters.status) ? store.filters.status : '';
  const notice = $('scan-warnings'),warnings = folder.scanWarnings || [],signature = JSON.stringify([folder.scanWarningCount,warnings]);
  notice.hidden = !folder.scanWarningCount;
  if (notice.dataset.signature !== signature) {
    notice.dataset.signature = signature;notice.firstChild.textContent = `扫描与导入提示 · ${folder.scanWarningCount || 0} 项`;
    const items = $('scan-warning-items');items.replaceChildren();for (const message of warnings) items.append(el('li','',message));
    if (folder.scanWarningCount > warnings.length) items.append(el('li','',`另有 ${folder.scanWarningCount-warnings.length} 项；请核对目录权限和文件来源后重扫。`));
  }
  localWorkspace?.sync();dialogs.syncExecution?.();
}
function emptyState() {
  const empty = store.error || !store.view.total;
  $('empty-state').hidden = !empty; $('file-list').hidden = Boolean(empty);
  if (!empty) return;
  const filtered = store.summary.counts.all && !store.error;
  $('empty-title').textContent = store.error ? '暂时无法读取这个目录' : filtered ? '没有符合条件的文件' : '这个文件夹还没有视频';
  $('empty-message').textContent = store.error || (filtered ? '试试其他名称，或清除筛选条件。' : '选择包含视频与字幕的文件夹后，匹配关系会显示在这里。');
  $('empty-action').textContent = store.error ? '重新扫描' : filtered ? '清除搜索与筛选' : '选择文件夹';
  if (!filtered) {
    const summary = adapter.state?.summary || store.summary;
    $('empty-title').textContent = store.error ? '暂时无法读取这个目录' : summary.finished ? '本批整理已结束' : summary.needsScan ? '扫描文件，建立匹配关系' : summary.folderId ? '这个目录还没有视频' : '从一个文件夹开始';
    $('empty-message').textContent = store.error || (summary.finished ? '实际结果已保存在操作记录中。重新扫描可核对当前文件。' : summary.needsScan ? '扫描只读取文件；核对预览并确认后才会整理字幕。' : adapter.state?.prototype ? '选择包含视频与字幕的目录。对比原型仅扫描与预览，文件保持原样。' : '选择或拖入包含视频与字幕的目录。所有文件均在本机处理。');
    $('empty-action').textContent = summary.folderId ? '重新扫描' : '选择文件夹';
  }
  $('empty-action').disabled = store.busy;
  if(document.body.dataset.welcome==='true'){
    $('empty-action').prepend(iconNode('folder'));
    $('empty-title').textContent='整理视频与字幕';
    $('empty-message').textContent='按住 Ctrl 多选或直接拖入多个文件夹，核对预览后再整理。';
  }
  $('empty-state').dataset.state = store.error ? 'error' : filtered ? 'filtered' : 'empty';
  $('empty-icon').innerHTML = '';
  const symbol = document.createElement('span'); symbol.dataset.icon = store.error ? 'alert' : filtered ? 'search' : 'folder'; $('empty-icon').append(symbol);icons($('empty-icon'));
}
store.addEventListener('change', async event => {
  $('file-list').removeAttribute('data-changing');
  list.hadDetailsError=Boolean(store.detailsError);
  updateSummary(); emptyState(); renderDetails(); await list.update(event.detail?.reset);
  if (store.busy) return;
  if(event.detail?.reset){
    $('inspector-content').scrollTop=0;
    revealRows($('file-list'),'.file-row');
  }
  document.documentElement.dataset.ready = 'true'; document.documentElement.dataset.loading = 'false';
  if (!store.busy) {feedback.endLoading();feedback.workflow(2);}
});
store.addEventListener('selection', () => {
  if(store.detailsError||list.hadDetailsError)updateSummary();
  list.hadDetailsError=Boolean(store.detailsError);
  renderDetails();list.draw();
  cue('select');
  const host=$('inspector-content');host.scrollTop=0;
  revealRows(host,':scope > section',8);
  const meter=$('list-items').querySelector('[aria-selected=true] .score-meter i');
  if(meter)animateOnce(meter,[{scale:'.22 1'},{scale:'1'}],{duration:340});
});
store.addEventListener('error',event => toast(event.detail,{tone:'error'}));
store.addEventListener('busy', () => {
  clearTimeout(searchTimer);updateSummary();
  // A review edit affects the selected row. Keep the surrounding list visible.
  if(store.mutating){$('file-list').dataset.changing='true';return;}
  feedback.startLoading();feedback.workflow(1);document.documentElement.dataset.loading = 'true';
});
store.addEventListener('loading', event => {$('footer-status').textContent = event.detail.message;feedback.setLoading(event.detail);});
async function load(scenario = lastScenario) {
  if(store.loading)return;
  try {
    await store.load(scenario);localWorkspace?.restoreOptions();
    if (store.error) toast(store.error,{tone:'error'});
    else if (!store.cancelled && document.body.dataset.page!=='downloads') {
      if (scenario !== 'restore') effects.burst(document.querySelector('.folder-symbol'));
      if (['scan','choose','append'].includes(scenario)) toast(`扫描完成 · ${store.view.total.toLocaleString()} 个视频`,{tone:'success',cue:'ready'});
    }
  } finally {$('file-list').setAttribute('aria-busy','false');if (!store.busy) feedback.endLoading();}
}
function filter(patch){
  if(store.busy||(!store.error&&!store.filterFailed&&Object.entries(patch).every(([key,value])=>store.filters[key]===value)))return;
  if(!('search' in patch))cue('select');
  return store.filter(patch).catch(error=>toast(error.message,{tone:'error'}));
}
$('search-input').addEventListener('compositionstart', () => {composing = true; clearTimeout(searchTimer);});
$('search-input').addEventListener('compositionend', () => {composing = false; filter({search: $('search-input').value});});
$('search-input').addEventListener('input', () => {clearTimeout(searchTimer); if (!composing) searchTimer = setTimeout(() => filter({search: $('search-input').value}), 100);});
effects.onFilter = status => filter({status});
$('extra-filter').addEventListener('change', event => filter({status: event.target.value || 'all'}));
$('file-type').addEventListener('change', event => filter({fileType: event.target.value}));
$('sort-name').addEventListener('click', () => filter({sortKey: 'name', sortDir: store.filters.sortKey === 'name' && store.filters.sortDir === 'asc' ? 'desc' : 'asc'}));
$('sort-score').addEventListener('click', () => filter({sortKey: 'score', sortDir: store.filters.sortKey === 'score' && store.filters.sortDir === 'asc' ? 'desc' : 'asc'}));
const bindTask=(id,fn)=>$(id).addEventListener('click',event=>perform(event.currentTarget,fn).catch(error=>toast(error.message,{tone:'error'})));
bindTask('dataset-button', () => load('choose'));
$('appearance-button').addEventListener('click', event => dialogs.open('appearance',event.currentTarget));
bindTask('history-button', () => dialogs.history());
bindTask('preview-button', () => dialogs.preview());
bindTask('scan-button', () => load());
$('empty-action').addEventListener('click', () => {if (store.error) load(!store.summary.folderId ? 'choose' : undefined);else if (store.summary.counts.all) filter({search:'',status:'all',fileType:''});else load(store.summary.folderId ? 'scan' : 'choose');});
function toggleDetails(show) {drawer.toggle(show);}
$('detail-toggle').addEventListener('click', () => toggleDetails());
$('close-details').addEventListener('click', () => {drawer.toggle(false);if(innerWidth>1120) $('file-list').focus();});
list.onInspect = () => {if(!document.querySelector('dialog[open]') && document.body.dataset.page!=='downloads')toggleDetails(true);};
document.addEventListener('keydown', event => {
  if (document.body.dataset.page==='downloads'||event.isComposing || composing) return;
  const activeDialog = document.querySelector('dialog[open]');
  if (activeDialog) return;
  if (event.ctrlKey && event.key.toLowerCase() === 'f') {event.preventDefault(); $('search-input').focus(); return;}
  if (event.ctrlKey && event.key === 'Enter') {event.preventDefault(); if (!$('preview-button').disabled) $('preview-button').click(); return;}
  if (event.key === 'Escape') {if (document.activeElement === $('search-input') && store.filters.search) filter({search:''});else if (innerWidth<=1120) drawer.toggle(false);return;}
  if (event.target.closest('input,select,textarea,button') || store.busy || !store.view.total) return;
  const current = store.view.ids.indexOf(store.selectedId); const step = Math.max(1,Math.floor($('file-list').clientHeight/ROW_HEIGHT));
  const positions = {ArrowDown: current+1, ArrowUp: current-1, Home: 0, End: store.view.total-1, PageDown: current+step, PageUp: current-step};
  if (event.key in positions) {event.preventDefault(); const index = Math.max(0,Math.min(store.view.total-1,positions[event.key])); store.select(store.view.ids[index]); list.ensureVisible(index);}
  else if (event.key === 'Enter') {event.preventDefault(); toggleDetails(true);}
});
if(electronHost?.updates)mountSoftwareUpdates({api:electronHost.updates,dialogs,store,toast});
const transfers=electronHost?.transfers&&!electronHost.prototype?mountTransfers({
  adapter,store,load,toast,burst:element=>effects.burst(element),
  dismissSuccess:()=>{if($('toast').dataset.tone==='success')feedback.notice.hide({immediate:true});}
}):null;
if(transfers){mountStudio();mountFeedback(electronHost.transfers);mountCache(adapter);}
async function inspectRow(rowId) {
  if(!store.view.ids.includes(rowId))await store.filter({search:'',status:'all',fileType:''});
  const index=store.view.ids.indexOf(rowId);
  if(index<0)throw new Error('当前扫描中找不到这项视频，请重新检查。');
  await store.select(rowId);
  list.ensureVisible(index);
  if(store.selectedId===rowId)toggleDetails(true);
}
localWorkspace = new LocalWorkspace({adapter,store,dialogs,feedback,load,toast,inspectRow,update:updateSummary});
window.addEventListener('pagehide', () => {feedback.destroy();drawer.destroy();}, {once:true});
await load('restore');
if (!store.error && store.summary.lastResultId) await dialogs.showResult(store.summary.lastResultId).catch(error => toast(error.message,{tone:'error'}));
// Reveal one coherent frame: resolved theme, offline font, controls and glass.
effects.buttons.refresh();
await document.fonts.ready;
document.documentElement.dataset.desktopBoot = 'painting';
// An occluded native view can suspend rAF while its loading cover waits for
// this signal. Fonts, channel and DOM are already ready; bound only paint wait.
await new Promise(resolve => {
  const finish = () => {clearTimeout(deadline);resolve();};
  const deadline = setTimeout(finish,200);
  requestAnimationFrame(() => requestAnimationFrame(finish));
});
document.documentElement.dataset.desktopBoot = 'ready';
if (globalThis.yingxuHost?.kind === 'electron') {
  const {startHdrLayer} = await import('./hdr-layer.js');
  startHdrLayer();
}
