import {mountDuplicates} from './duplicates.js';
import {cue} from './feedback-cues.js';
import {el,button,iconNode} from './icons.js';
import {applyPrototypeMode} from './prototype-mode.js';
import {prepareNeedsDialog, SubtitleNeedsPanel} from './subtitle-needs.js';
import {perform,revealRows} from './interaction.js';

const $ = id => document.getElementById(id);
const pageControls = prefix => {
  const root = el('div','page-nav');root.id = `${prefix}-paging`;
  const previous = button('','icon-button small',null,'left');previous.id = `${prefix}-previous`;previous.setAttribute('aria-label','上一页');
  const next = button('','icon-button small',null,'arrow');next.id = `${prefix}-next`;next.setAttribute('aria-label','下一页');
  const label = el('span');label.id = `${prefix}-page`;root.append(previous,label,next);return root;
};

export function prepareLocalWorkspace() {
  prepareNeedsDialog();
  document.title = '映序 · 字幕工作台';
  document.documentElement.dataset.workspaceMode = 'local';
  $('dataset-button').replaceChildren(iconNode('folder'),document.createTextNode('选择文件夹'));
  $('scan-button').replaceChildren(iconNode('refresh'),document.createTextNode('扫描文件'));
  const options = button('扫描选项','subtle-button',null,'settings');options.id = 'scan-options-button';$('scan-button').before(options);
  const duplicates = button('查重','subtle-button',null,'copy');
  duplicates.id='duplicates-button';duplicates.title='查找重复文件';duplicates.disabled=true;
  duplicates.setAttribute('aria-label',duplicates.title);duplicates.setAttribute('aria-haspopup','dialog');
  document.querySelector('.page-heading').append(duplicates);
  const online = button('在线字幕','secondary',null,'search');online.id = 'online-subtitles-button';online.title = '为未匹配的视频批量查找字幕，打开后确认搜索';online.disabled = true;
  document.querySelector('.page-heading').append(online);
  const inbox=button('下载暂存','subtle-button',null,'inbox');inbox.id='subtitle-inbox';document.querySelector('.page-heading').append(inbox);
  const reveal = button('','icon-button',null,'folder');
  reveal.id = 'open-folder-button';reveal.disabled = true;
  const add = button('添加','subtle-button',null,'plus');
  add.id = 'add-folders-button';add.hidden = true;
  add.setAttribute('aria-label','添加文件夹');add.setAttribute('aria-haspopup','dialog');
  add.title = '追加其他位置的文件夹并重新扫描  Ctrl+Shift+O';
  $('dataset-button').title = '重新选择文件夹，按住 Ctrl 或 Shift 可多选';
  $('dataset-button').before(reveal,add);
  document.querySelector('.footer-mode').textContent = '预览确认后才会整理字幕';
  const warnings = el('details','scan-notice');warnings.id = 'scan-warnings';warnings.hidden = true;
  const messages = el('ul');messages.id = 'scan-warning-items';warnings.append(el('summary'),messages);document.querySelector('.collection').prepend(warnings);
  const draft=el('div','notice');draft.id='draft-notice';draft.hidden=true;document.querySelector('.collection').prepend(draft);
  const recovery = el('div','notice warning');recovery.id='recovery-notice';recovery.hidden=true;
  const recoveryText=el('span');recoveryText.id='recovery-notice-text';
  const recoveryOpen=button('查看任务','secondary');recoveryOpen.id='recovery-open';recovery.append(recoveryText,recoveryOpen);document.querySelector('.collection').prepend(recovery);
  const actions = el('div','footer-actions');$('preview-button').before(actions);
  const stop = button('取消扫描','stop-task',null,'x');stop.id = 'stop-task';stop.hidden = true;actions.append(stop,$('preview-button'));
  $('preview-dialog').querySelector('.confirmation-strip > span').textContent = '只执行本次预览中的变更。文件发生变化会中止操作，已有文件不会被覆盖。';
  $('execute-button').replaceChildren(iconNode('check'),document.createTextNode('确认整理'));
  $('execute-button').title = '请先核对目标并勾选确认';
  $('history-dialog').querySelector('.eyebrow').textContent = '保存在本机';
  $('history-dialog').querySelector('.dialog-footer .subtle-text').textContent = '整理记录保存在本机。恢复与撤销都需重新核对。';
  const chooser = el('select','history-chooser');chooser.id = 'history-record';chooser.setAttribute('aria-label','选择本地整理记录');$('history-title').after(chooser);
  const warning = el('div','notice error');warning.id = 'history-warning';warning.hidden = true;$('history-content').before(warning);
  const tools=el('div','history-operation-tools');tools.id='history-operation-tools';tools.hidden=true;
  for(const [id,label,icon] of [['resume-record','核对并继续','play'],['undo-record','预览撤销','undo'],['archive-record','稍后处理','history'],['operation-cache','打开恢复缓存','folder']]){const control=button(label,'secondary',null,icon);control.id=id;tools.append(control);}
  $('history-content').before(tools);
  const exportButton = button('导出记录','secondary',null,'transfer');exportButton.id = 'export-record';
  $('history-dialog').querySelector('.dialog-footer').prepend(pageControls('history'),exportButton);
  $('candidate-dialog').querySelector('.dialog-footer').prepend(pageControls('candidate'));
  const dialog = el('dialog','compact-dialog');dialog.id = 'scan-options-dialog';dialog.setAttribute('aria-labelledby','scan-options-title');
  const heading = el('div','dialog-heading'), title = el('h2','','扫描选项');title.id = 'scan-options-title';title.tabIndex = -1;title.setAttribute('data-initial-focus','');
  const close = button('','icon-button',null,'x');close.dataset.close = '';close.setAttribute('aria-label','关闭扫描选项');heading.append(title,close);dialog.append(heading);
  for (const [id,label,description,checked] of [
    ['recursive-setting','包含子文件夹','读取所选目录中的视频与字幕',true],
    ['move-setting','字幕移至视频所在目录','关闭时保留字幕原来的文件夹',false],
    ['embedded-enabled','检查视频内字幕','符合语言要求就通过，不导出、不下载外挂',true],
  ]) {
    const row = el('label','setting-row'),copy = el('span'),input = el('input');input.type = 'checkbox';input.id = id;input.checked = checked;input.role = 'switch';
    copy.append(el('strong','',label),el('small','',description));row.append(copy,input);dialog.append(row);
  }
  const languageRow = el('label','theme-setting'),languageCopy = el('span'),languageSelect = el('select');languageSelect.id = 'embedded-language';languageSelect.setAttribute('aria-label','已有字幕的语言要求');
  languageCopy.append(el('strong','','内嵌字幕的语言要求'),el('small','','语言不符时继续匹配外挂；未标注默认不通过'));
  for (const [value,label] of [['chinese','中文（双语优先）'],['bilingual','仅中英双语'],['simplified','简体中文'],['traditional','繁体中文'],['english','英语'],['japanese','日语'],['korean','韩语'],['any','任意语言（含未标注）']]) {const option = el('option','',label);option.value = value;languageSelect.append(option);}
  languageRow.append(languageCopy,languageSelect);dialog.append(languageRow);
  dialog.append(el('p','dialog-note','更改选项后需要重新扫描；之前的匹配计划和预览会失效。'));
  const scan = button('开始扫描','primary',null,'refresh');scan.id = 'scan-options-start';dialog.append(scan);document.body.append(dialog);
}

export class LocalWorkspace {
  constructor({adapter,store,dialogs,feedback,load,toast,update,inspectRow}) {
    Object.assign(this,{adapter,store,dialogs,feedback,load,toast,update,inspectRow});this.lastJob = null;
    mountDuplicates({adapter,store,dialogs,toast});
    this.needs=new SubtitleNeedsPanel({adapter,store,dialogs,load,toast,inspectRow});
    adapter.readOptions = () => ({recursive:$('recursive-setting').checked,move:$('move-setting').checked});
    const bind=(id,task)=>$(id).addEventListener('click',e=>perform(e.currentTarget,task).catch(error=>toast(error.message,{tone:'error'})));
    bind('subtitle-inbox',()=>adapter.request('subtitle.inbox'));
    bind('online-subtitles-button',()=>this.openSubtitles(store.summary.counts?.all===1?store.selectedId:undefined));
    bind('recovery-open',()=>dialogs.history(true));
    $('scan-options-button').addEventListener('click',() => dialogs.open('scan-options'));
    $('scan-options-start').addEventListener('click',async () => {await dialogs.modals['scan-options'].close();load('scan').catch(error => toast(error.message,{tone:'error'}));});
    bind('open-folder-button',() => this.openFolders());
    bind('add-folders-button',() => load('append'));
    bind('keep-folders',() => this.keepFolders());
    $('folder-list').addEventListener('change',() => this.syncFolderList());
    adapter.addEventListener('duplicatefolders',() => toast('所选文件夹已在列表中，保留当前审阅。'));
    $('stop-task').addEventListener('click',async () => {
      const job = adapter.state?.job;if (!job) return;$('stop-task').disabled = true;
      try {await adapter.request(job.kind === 'scan' ? 'scan.cancel' : 'job.stop',{jobId:job.jobId});}
      catch (error) {toast(error.message,{tone:'error'});this.sync();}
    });
    for (const id of ['recursive-setting','move-setting']) $(id).addEventListener('change',async () => {
      const options = adapter.readOptions();$('recursive-setting').disabled = $('move-setting').disabled = true;
      try {await adapter.request('scan.configure',options);await load('restore');toast('扫描选项已更新，请重新扫描');}
      catch (error) {toast(error.message,{tone:'error'});this.restoreOptions();}
      finally {$('recursive-setting').disabled = $('move-setting').disabled = false;this.sync();}
    });
    for (const id of ['embedded-enabled','embedded-language']) $(id).addEventListener('change',async () => {
      $('embedded-enabled').disabled = $('embedded-language').disabled = true;
      try {await adapter.request('embedded.configure',{enabled:$('embedded-enabled').checked,language:$('embedded-language').value});await load('restore');toast('字幕语言要求已保存，请重新扫描');}
      catch (error) {toast(error.message,{tone:'error'});this.restoreOptions();}
      finally {this.sync();}
    });
    adapter.addEventListener('folderdrop',() => {if (!store.loading) load('scan').catch(error => toast(error.message,{tone:'error'}));});
    adapter.addEventListener('error',event => toast(event.detail,{tone:'error'}));
    adapter.addEventListener('backend',event => {
      const {job,busy} = event.detail;
      if (busy && job?.status === 'running' && job.kind!=='duplicates' && !(job.kind==='cache_cleanup'&&$('cache-panel')?.open)) {
        if (job.jobId !== this.lastJob) {
          feedback.startLoading(job.kind);this.lastJob = job.jobId;
          if(job.kind==='scan')cue('scan',document.querySelector('.loading-symbol'));
        }
        feedback.setLoading(job);feedback.workflow(job.kind === 'scan' ? 1 : job.kind === 'apply' ? 3 : 2);
      } else if (!store.loading) feedback.endLoading();
      if(job?.kind==='match_download'&&!busy&&job.status!=='running'&&this.lastMatch!==job.jobId){
        this.lastMatch=job.jobId;
        this.showMatch(job).catch(error=>toast(error.message,{tone:'error'}));
      }
      if (job?.kind === 'import' && !busy && job.status !== 'running' && this.lastImport !== job.jobId) {
        this.lastImport = job.jobId;
        // Native imports have no waiting JS request; refresh the actual review once.
        if (job.status === 'completed') {
          load('restore').then(async () => {
            const result=job.result?.jobResult?await adapter.jobResult(job.jobId):job.result;
            if(result.rowId)await store.select(result.rowId);
            toast(`已导入 ${result.imported} 份下载 · ${result.assigned} 个匹配待确认；多个候选请人工选择`,{tone:'success',cue:'import'});
          }).catch(error => toast(error.message,{tone:'error'}));
        } else toast(job.message,{tone:'error'});
      }
      update();this.sync();dialogs.syncExecution();
    });
    window.addEventListener('keydown',event => {
      if(document.body.dataset.page==='downloads')return;
      if (event.isComposing || document.querySelector('dialog[open]')) return;
      if (event.ctrlKey && event.key.toLowerCase() === 'o') {event.preventDefault();if (!store.busy) load(event.shiftKey && store.summary.folderId ? 'append' : 'choose');}
      if (event.key === 'F5') {event.preventDefault();if (!store.busy && store.summary.folderId) load('scan');}
    });
  }
  async openFolders() {
    const {folderId,folderCount}=this.store.summary;
    if (folderCount < 2) return this.adapter.request('file.reveal',{fileId:folderId});
    const {entries}=await this.adapter.request('folder.list',{folderId,limit:128});
    if (this.store.summary.folderId!==folderId || entries.length!==folderCount) return;
    this.listSelection=folderId;
    const list=$('folder-list');
    list.replaceChildren(...entries.map(({fileId,displayPath},index)=>{
      const row=el('div','folder-entry'),label=el('label'),keep=el('input');
      keep.type='checkbox';keep.checked=true;keep.value=fileId;
      const path=el('span','folder-entry-path',displayPath);
      path.setAttribute('translate','no');path.title=displayPath;
      const number=el('span','folder-number',String(index+1).padStart(2,'0'));
      label.append(keep,number,path);
      const show=button('','icon-button',null,'folder');
      show.title='打开所选文件夹';show.setAttribute('aria-label',show.title);
      show.addEventListener('click',()=>perform(show,()=>this.adapter.request('file.reveal',{fileId}))
        .catch(error=>this.toast(error.message,{tone:'error'})));
      row.append(label,show);
      return row;
    }));
    this.syncFolderList();
    this.dialogs.open('folders',$('open-folder-button'));
    list.scrollTop=0;
    revealRows(list,'.folder-entry');
  }
  syncFolderList() {
    const inputs=$('folder-list').querySelectorAll('input');
    const count=$('folder-list').querySelectorAll('input:checked').length;
    $('kept-folders').textContent='已选 '+count+' / '+inputs.length;
    $('keep-folders').disabled=!count || count===inputs.length || this.store.busy;
  }
  async keepFolders() {
    const folderIds=Array.from($('folder-list').querySelectorAll('input:checked'),input=>input.value);
    if(!folderIds.length || this.store.busy) return;
    await this.adapter.request('folder.keep',{folderId:this.listSelection,folderIds});
    await this.dialogs.modals.folders.close();
    await this.load('scan');
  }
  restoreOptions() {const summary = this.adapter.state?.summary, options = summary?.options;if (options) {$('recursive-setting').checked = options.recursive;$('move-setting').checked = options.move;}if (summary?.embeddedOptions) {$('embedded-enabled').checked = summary.embeddedOptions.enabled;$('embedded-language').value = summary.embeddedOptions.language;}}
  async showMatch(job){
    await globalThis.yingxuHost?.workspace?.focusReview?.();
    if(job.status!=='completed')throw Error(job.message||'未能匹配，请核对暂存字幕。');
    const result=await this.adapter.jobResult(job.jobId);
    if(document.body.dataset.page==='downloads')$('mode-local').click();
    await this.load('restore');
    if(this.store.summary.scanId!==result.scanId||this.store.summary.revision!==result.revision)
      throw Error('工作台内容已变化，请核对当前影片。');
    await this.inspectRow(result.rowId);
    if(this.store.details?.rowId!==result.rowId)throw Error('请重新选择这部影片核对字幕。');
    if(result.episodeCount){
      const note=result.assigned?'已按季集匹配 '+result.assigned+' 集，请核对后确认。':'保留已有字幕，可按集选择其他版本。';
      this.toast(note,{tone:'success',cue:'match'});
    }
    if(result.choose)await this.dialogs.candidates(result.artifactId);
    else{
      $('inspector-actions').querySelector('button')?.focus({preventScroll:true});
      if(!result.episodeCount)this.toast('已选中下载的字幕，请核对后预览。',{tone:'success',cue:'match'});
    }
  }
  async openSubtitles(rowId) {
    if (this.store.busy || this.openingSubtitles) return;
    this.openingSubtitles = true;this.sync();
    try {
      const result = await this.adapter.request('subtitle.open',this.store.params(rowId ? {rowId,external:true} : {}));
      this.toast(`已打开在线字幕 · 本批 ${result.taskCount} 个视频${result.remaining ? `，另有 ${result.remaining} 个待后续处理` : ''}，确认搜索后才会联网`);
    } catch (error) {this.toast(error.message,{tone:'error'});}
    finally {this.openingSubtitles = false;this.sync();}
  }
  sync() {
    const {adapter,store} = this,job = adapter.state?.job;
    if(adapter.state?.interruptedTasks&&!this.shownRecovery){this.shownRecovery=true;this.toast(`上次有 ${adapter.state.interruptedTasks} 个字幕查找中断，未自动重试。请重新查找。`);}
    const draft=adapter.state?.draft;$('draft-notice').hidden=!draft?.message;$('draft-notice').textContent=draft?.message||'';
    const pending=adapter.state?.recoveryPending||0;$('recovery-notice').hidden=!pending;
    $('recovery-notice-text').textContent=`有 ${pending} 个文件任务待核对；不会自动继续。`;$('recovery-open').disabled=store.busy;
    $('scan-options-button').disabled = store.busy;$('scan-options-start').disabled = store.busy || !store.summary.folderId;
    const reveal=$('open-folder-button'), multiple=store.summary.folderCount>1;
    reveal.disabled = store.busy || !store.summary.folderId;
    if(reveal.dataset.multiple!==String(multiple)){
      reveal.dataset.multiple=String(multiple);
      reveal.title=multiple?'管理文件夹':'打开所选文件夹';
      reveal.setAttribute('aria-label',reveal.title);
      if(multiple)reveal.setAttribute('aria-haspopup','dialog');else reveal.removeAttribute('aria-haspopup');
      reveal.replaceChildren(iconNode(multiple?'checklist':'folder'));
      if(multiple)reveal.append(el('span','manage-label','管理'));
    }
    $('add-folders-button').hidden=!store.summary.folderId;
    $('add-folders-button').disabled=store.busy || store.summary.folderCount>=128;
    $('duplicates-button').disabled = store.busy || !store.summary.scanId;
    $('online-subtitles-button').disabled = store.busy || this.openingSubtitles || !store.summary.scanId;
    $('subtitle-needs-button').disabled=store.busy||!store.summary.scanId;
    const stopping = adapter.state?.busy && job?.status === 'running' && ['scan','apply','undo','reconcile','recovery','undo_preview','needs','duplicates'].includes(job.kind);
    $('stop-task').hidden = !stopping;$('stop-task').disabled = Boolean(job?.stopRequested);
    $('stop-task').lastChild.textContent = job?.stopRequested ? '正在停止…' : job?.kind === 'apply' ? '停止整理' : job?.kind==='undo'?'停止撤销':job?.kind==='scan'?'取消扫描':'取消核对';
    $('history-button').disabled = store.busy;
    $('embedded-enabled').disabled = store.busy;$('embedded-language').disabled = store.busy || !$('embedded-enabled').checked;
    if (stopping || (job && ['failed','cancelled'].includes(job.status))) $('footer-status').textContent = job.message;
    applyPrototypeMode(adapter.state);
  }
}
