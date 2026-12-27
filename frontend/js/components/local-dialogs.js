import {revealRenames} from './outcomes.js';
import {cue} from './feedback-cues.js';
import {WorkspaceDialogs} from './dialogs.js';
import {el,iconNode,button,language,badge} from './icons.js';
import {applyPrototypeMode} from './prototype-mode.js';
import {animateOnce,perform,revealRows} from './interaction.js';

const $ = id => document.getElementById(id);
const PAGE_SIZE = 20, CANDIDATE_SIZE = 6;

// Production dialogs share the established modal, focus and appearance controls.
// Python owns every matching decision, frozen filename and execution token.
export class LocalWorkspaceDialogs extends WorkspaceDialogs {
  constructor(...args) {
    super(...args);this.adapter = this.store.adapter;this.records = [];this.historyPage = 0;
    this.executing = false;this.previewLoading = false;this.historyLoading = false;
    const bind = (id,run) => $(id).addEventListener('click',e => perform(e.currentTarget,run).catch(error => this.toast(error.message,{tone:'error'})));
    bind('preview-prev',()=>this.turnPreview(-1));
    bind('preview-next',()=>this.turnPreview(1));
    $('preview-ack').addEventListener('change',() => {
      this.syncExecution();
      const submit=$('execute-button');
      if(!submit.disabled){
        // Keep both hit targets still while the approval moves into the button.
        animateOnce(submit,[{backgroundPosition:'100% 0'},{backgroundPosition:'0% 0'}],{duration:540});
      }
    });
    bind('execute-button',() => this.execute());
    bind('candidate-previous',() => this.candidatePage(this.candidateOffset-CANDIDATE_SIZE));
    bind('candidate-next',() => this.candidatePage(this.candidateOffset+CANDIDATE_SIZE));
    bind('history-previous',() => this.recordPage(this.historyPage-1));
    bind('history-next',() => this.recordPage(this.historyPage+1));
    bind('export-record',() => this.exportRecord());
    bind('resume-record',()=>this.operationPreview('operation.resumePreview'));
    bind('undo-record',()=>this.operationPreview('operation.undoPreview'));
    bind('archive-record',async()=>{if(!this.record)return;await this.adapter.request('operation.archive',{runId:this.record.recordId,acknowledged:true});await this.adapter.request('app.state');await this.recordPage(0);this.toast('已保留文件与缓存，可稍后在记录中继续核对。');});
    bind('operation-cache',()=>this.adapter.request('operation.cache'));
    $('history-record').addEventListener('change',() => this.recordPage(0,$('history-record').value).catch(error => this.toast(error.message,{tone:'error'})));
    this.syncExecution();
  }
  syncExecution() {
    const summary = this.adapter.state?.summary;
    if (this.plan && (!this.plan.operation||this.plan.operation==='apply') && summary && (this.plan.scanId !== summary.scanId || this.plan.revision !== summary.revision)) {
      this.plan.canExecute = false;
      $('preview-ack').checked = false;
      $('preview-summary').textContent = '匹配内容已变化，请关闭并重新生成预览。';
    }
    const ack=$('preview-ack'),submit=$('execute-button'),blocked=this.store.busy||this.executing||this.previewLoading;
    const allowed=Boolean(this.plan?.canExecute);
    if(!allowed)ack.checked=false;
    ack.disabled = blocked || !allowed;
    submit.disabled = ack.disabled || !ack.checked;
    submit.title = !allowed ? (this.plan?.executionReason || '当前计划不可执行，请检查预览提示') :
      blocked ? '正在处理，请稍候' : ack.checked ? '执行已核对的变更' : '请先核对目标并勾选确认';
    ack.title = !allowed ? submit.title : '';
    this.syncRecordControls();
    applyPrototypeMode(this.adapter.state);
    const state=submit.disabled?'locked':'ready';
    if(submit.dataset.status!==state){
      submit.dataset.status=state;
      submit.firstElementChild?.replaceWith(iconNode(submit.disabled?'lock':'check'));
      if(!submit.disabled)animateOnce(submit.firstElementChild,[{scale:'.5',rotate:'-24deg'},{scale:'1.2'},{scale:'1',rotate:'0deg'}],{duration:320});
    }
  }
  syncRecordControls() {
    const blocked = this.store.busy || this.historyLoading || this.previewLoading;
    $('history-dialog').dataset.empty=String(!this.record);
    $('history-record').hidden=this.records.length<2;
    $('history-paging').hidden=!this.record || this.record.itemCount<=PAGE_SIZE;
    $('history-record').disabled = blocked || !this.records.length;
    $('export-record').disabled = blocked || !this.record;
    $('history-previous').disabled = blocked || !this.record || !this.historyPage;
    $('history-next').disabled = blocked || !this.record || (this.historyPage+1)*PAGE_SIZE >= this.record.itemCount;
    const modern=this.adapter.state?.runtime==='python-stdlib';$('history-operation-tools').hidden=!modern;
    $('resume-record').hidden=!this.record?.canResume&&!this.record?.needsRecovery;
    $('resume-record').disabled=blocked||!this.record?.canResume;
    $('undo-record').hidden=!this.record?.canUndo;
    $('undo-record').disabled=blocked||!this.record?.canUndo;
    $('archive-record').hidden=!this.record?.needsRecovery;$('archive-record').disabled=blocked;
    $('operation-cache').disabled=blocked;
    $('export-record').hidden=modern&&this.adapter.state?.stage==='R3';
  }
  async candidates(artifactId=null) {
    if (this.store.busy || this.candidateLoading || !this.store.details) return;
    this.candidateRow = this.store.details;
    this.candidateArtifact=artifactId;
    $('candidate-title').textContent=artifactId?'选择下载包里的字幕':'选择外挂字幕';
    try{
      this.candidateLoading=true;await this.candidatePage(0);
      if(this.store.details!==this.candidateRow || document.body.dataset.page==='downloads')return;
      this.modals.candidate.open();
      revealRows($('candidate-list'),'.candidate-card');
    }finally{this.candidateLoading=false;}
  }
  async candidatePage(offset) {
    if (this.store.busy) return;
    const row = this.candidateRow;if (!row || row.rowId !== this.store.selectedId) throw new Error('选择已变化，请重新打开候选字幕。');
    $('candidate-previous').disabled = $('candidate-next').disabled = true;
    let response;
    try {response = await this.adapter.request('review.candidates',this.store.params({rowId:row.rowId,offset:Math.max(0,offset),limit:CANDIDATE_SIZE,...(this.candidateArtifact?{artifactId:this.candidateArtifact}:{})}));}
    catch (error) {$('candidate-previous').disabled = !this.candidateOffset;$('candidate-next').disabled = (this.candidateOffset || 0)+CANDIDATE_SIZE >= (this.candidateTotal || 0);throw error;}
    if(row!==this.candidateRow||row!==this.store.details)return;
    const direction=offset>this.candidateOffset?12:-12;
    this.candidateOffset = response.offset;this.candidateTotal = response.total;
    $('candidate-dialog').dataset.single=String(response.total===1);
    $('candidate-video').textContent = row.video.name;$('candidate-list').replaceChildren();
    for (const candidate of response.rows) {
      const preferred=candidate.recommended||candidate.sameEpisode;
      const card = el('article',`candidate-card${preferred ? ' recommended' : ''}`);card.dataset.candidateId = candidate.subtitleId;
      const header = el('header');header.append(language(candidate.variantLabel || candidate.language),el('span','',candidate.recommended ? '优先核对' : `候选 ${candidate.rank+1}`));
      if(candidate.sameEpisode){
        header.replaceChildren(language(candidate.episode),el('span','','下载暂存 · 同剧同集'));
        if(candidate.variantLabel&&candidate.language!=='未标记')header.prepend(language(candidate.variantLabel));
      }
      const score=Math.round(candidate.score*100);
      const metric=el('div','candidate-score'),bar=el('div','match-track'),fill=el('i');
      fill.style.width=Math.max(0,Math.min(100,score))+'%';bar.append(fill);
      metric.append(el('strong','',score+' 分'),bar,el('small','',candidate.episode||'未识别集数'));
      metric.title='文件名匹配分，不代表匹配概率';
      card.append(header,el('h3','',candidate.name));
      if(!candidate.sameEpisode)card.append(metric);
      card.append(el('p','candidate-reason',candidate.reason));
      const location=el('details','path-details');
      location.append(el('summary','',candidate.imported?'评分依据与暂存位置':'评分依据与文件位置'));
      if(candidate.sameEpisode)location.append(metric);
      if (candidate.assessment) {
        const evidence=el('ul','basis-list');
        for (const text of [...candidate.assessment.evidence,...candidate.assessment.missing,...candidate.assessment.whyReview]) evidence.append(el('li','',text));
        for (const [label,value] of [['视频侧差距',candidate.assessment.videoMargin],['字幕侧差距',candidate.assessment.subtitleMargin]]) if (value!=null) evidence.append(el('li','',`${label} ${(value*100).toFixed(1)} 分`));
        location.append(evidence);
      }
      const path = el('p','subtle-text',candidate.displayPath);path.title = candidate.displayPath;
      location.append(path);
      if (candidate.conflict) {const warning = el('div','notice warning');warning.append(iconNode('alert'),document.createTextNode(candidate.assessment?.conflicts.join('；') || '匹配信息有冲突，请核对后选择。'));card.append(warning);}
      const sameVariant = sub => sub.variantKey && candidate.variantKey ? sub.variantKey === candidate.variantKey : sub.language === candidate.language;
      card.append(location);
      const same=row.subtitles.some(sub=>sub.subtitleId===candidate.subtitleId);
      const assign = button(candidate.disabled ? (same?'已关联':'暂不可选') : row.subtitles.some(sameVariant) ? '替换相同语言与用途' : '使用这份字幕',preferred&&!candidate.disabled ? 'primary' : 'secondary',() => perform(assign,async () => {
        if (this.store.busy) return;assign.disabled = true;
        try {
          if (this.store.selectedId !== row.rowId) throw new Error('选择已变化，请重新打开候选字幕。');
          const replace = row.subtitles.find(sameVariant);
          await this.mutate('review.assign',{subtitleId:candidate.subtitleId,replaceId:replace?.subtitleId || null});await this.modals.candidate.close();
        } catch (error) {this.toast(error.message,{tone:'error'});assign.disabled = Boolean(candidate.disabled);}
      }),candidate.disabled ? (same?'check':'lock'):'pair');
      if(candidate.disabled)assign.title=candidate.reason;
      assign.disabled = candidate.disabled;card.append(assign);$('candidate-list').append(card);
    }
    if (!response.total) {
      const empty=el('div','command-empty');
      empty.append(el('p','','没有可选外挂字幕。可从下载暂存中匹配，或在线查找。'));
      for(const [label,id,symbol] of [['下载暂存','subtitle-inbox','inbox'],['在线查找','inspector-online','search']]){
        if(!$(id)||$(id).hidden)continue;
        empty.append(button(label,'secondary',async()=>{await this.modals.candidate.close();if(this.store.details===row)$(id).click();},symbol));
      }
      $('candidate-list').append(empty);
    }
    $('candidate-page').textContent = `${response.total} 份候选 · 第 ${Math.floor(response.offset/CANDIDATE_SIZE)+1} / ${Math.max(1,Math.ceil(response.total/CANDIDATE_SIZE))} 页`;
    $('candidate-previous').disabled = !response.offset;$('candidate-next').disabled = response.offset+CANDIDATE_SIZE >= response.total;
    $('candidate-paging').hidden=response.total<=CANDIDATE_SIZE;
    $('candidate-list').scrollTop=0;
    if($('candidate-dialog').open)revealRows($('candidate-list'),'.candidate-card',direction);
  }
  async preview() {
    if (this.store.busy || this.previewLoading) return;
    this.previewLoading = true;this.plan = null;this.syncExecution();
    try {
      this.plan = await this.adapter.request('preview.create',this.store.params());this.page = 0;$('preview-ack').checked = false;
      await this.renderPlan();this.modals.preview.open();cue('preview',$('preview-title'));this.feedback.workflow(3);revealRows($('preview-items'),'.preview-item');
    } finally {this.previewLoading = false;this.syncExecution();}
  }
  async turnPreview(delta) {
    if(this.executing||this.previewLoading||!this.plan)return;
    const page=this.page+delta;
    if(page<0||page*PAGE_SIZE>=this.plan.itemCount)return;
    this.previewLoading=true;this.syncExecution();
    try{await this.renderPlan(page);}
    catch(error){
      // Keep the last successfully rendered page. Failed reads void the acknowledgement.
      $('preview-ack').checked=false;
      this.plan.canExecute=false;
      $('preview-summary').textContent='这一页加载失败，请关闭后重新生成预览。';
      throw error;
    }finally{
      this.previewLoading=false;this.syncExecution();
      $('preview-prev').disabled=this.page===0;
      $('preview-next').disabled=(this.page+1)*PAGE_SIZE>=this.plan.itemCount;
    }
  }
  async renderPlan(page=0) {
    const plan = this.plan;if (!plan) return;
    $('preview-prev').disabled = $('preview-next').disabled = true;
    const operation=plan.operation||'apply';
    const response = await this.adapter.request(operation==='apply'?'preview.query':'operation.query',{
      ...(operation==='apply'?{}:{runId:plan.runId}),snapshotId:plan.snapshotId,offset:page*PAGE_SIZE,limit:PAGE_SIZE});
    if(this.plan!==plan)return;
    const direction=page>this.page?12:-12;
    this.page=page;
    $('preview-title').textContent=operation==='undo'?'撤销预览':operation==='resume'?'恢复预览':'变更预览';
    $('preview-dialog').querySelector('.eyebrow').textContent=operation==='undo'?'还原文件':operation==='resume'?'继续未完成的操作':'批量整理';
    $('preview-dialog').querySelector('.dialog-footer [data-close]').textContent=operation==='apply'?'返回继续审阅':'取消';
    $('execute-button').lastChild.textContent=operation==='undo'?'确认撤销':operation==='resume'?'确认继续':'确认整理';
    const count=plan.remainingCount??plan.changeCount;
    const progress=operation==='undo'?`${count} 份字幕待撤销`:operation==='resume'?`${count} 项待继续 · ${plan.completedCount||0} 项已完成`:`${count} 份字幕可整理 · ${plan.unmatchedCount} 个视频未匹配`;
    $('preview-summary').textContent = `${progress} · ${plan.executionReason || (this.adapter.state?.prototype ? '对比原型仅展示名称变更，不执行文件操作' : '核对后才会修改文件')}`;
    const warning = $('preview-warning');warning.hidden = !plan.pendingCount && !plan.conflictCount;
    warning.textContent = `还有 ${plan.pendingCount} 项匹配待确认、${plan.conflictCount} 项冲突。${operation==='apply'?'请返回审阅后重新生成预览。':'请按下方提示处理文件，再从操作记录重新核对。'}`;
    const labels = {rename:['待整理','待整理'],skipped:['已跳过','已跳过'],unchanged:['已符合','无需变更'],pending:['需确认','待确认'],blocked:['存在冲突','已阻止'],unmatched:['未匹配','未匹配']};
    const fragment = document.createDocumentFragment();
    for (const item of response.items) {
      const row = el('div','preview-item'),source = el('div'),target = el('div','preview-target');
      source.append(el('small','',item.videoName),el('strong','',item.sourceName),el('small','',item.sourcePath));
      if(item.message)source.append(el('small','',item.message));
      target.append(el('strong','',item.targetName),el('small','',item.targetPath));
      const label = labels[item.action] || ['未匹配','未匹配'],status = badge(label[0]);status.lastChild.textContent = label[1];
      if(item.action==='rename')row.dataset.change='true';
      row.append(source,iconNode('arrow','preview-link'),target,status);fragment.append(row);
    }
    $('preview-items').replaceChildren(fragment);$('preview-items').scrollTop = 0;
    const pages = Math.max(1,Math.ceil(plan.itemCount/PAGE_SIZE));
    $('preview-page-label').textContent = `${plan.itemCount} 项 · 第 ${this.page+1} / ${pages} 页`;
    $('preview-prev').disabled = this.page === 0;$('preview-next').disabled = this.page+1 >= pages;
    $('preview-prev').parentElement.hidden=pages<=1;
    if($('preview-dialog').open)revealRows($('preview-items'),'.preview-item',direction);
  }
  async execute() {
    if ($('execute-button').disabled || this.executing) return;
    const plan = this.plan;this.executing = true;this.syncExecution();
    try {
      const operation=plan.operation||'apply';
      const started = await this.adapter.start(operation==='apply'?'organize.confirmAndStart':'operation.confirm',{
        ...(operation==='apply'?{scanId:plan.scanId,reviewRevision:plan.revision}:{runId:plan.runId}),
        snapshotId:plan.snapshotId,confirmationToken:plan.confirmationToken,acknowledged:$('preview-ack').checked});
      plan.canExecute = false;await this.modals.preview.close();
      const result = await this.adapter.waitJob(started.jobId);await this.store.refresh(true);await this.showResult(result.batchId);
      const alert=this.record.errors||this.record.historyError?'error':this.record.cancelled||this.record.issue?'review':null;
      cue(alert||(operation==='undo'?'undo':'finish'),$('history-content').querySelector('.result-counts strong'));
    } catch (error) {
      plan.canExecute = false;this.toast(`${error.message} 请重新核对预览后操作。`,{tone:'error'});
      try {if (!this.store.busy) await this.store.refresh(true);} catch { /* A later explicit scan can restore the view. */ }
    } finally {this.executing = false;this.syncExecution();}
  }
  updateRecords(records) {
    this.records = records;$('history-record').replaceChildren();
    for (const record of records) {const option = el('option','',`${record.title} · ${this.time(record.time)}`);option.value = record.recordId;$('history-record').append(option);}
  }
  time(value) {const date = new Date(value);return Number.isNaN(date.valueOf()) ? value : date.toLocaleString('zh-CN',{hour12:false});}
  async history(preferRecovery=false) {
    if (this.store.busy || this.historyLoading) return;
    this.historyLoading = true;this.syncRecordControls();
    try {this.updateRecords(await this.adapter.request('history.list',{limit:30}));}
    finally {this.historyLoading = false;this.syncRecordControls();}
    if (this.records.length) await this.recordPage(0,(preferRecovery&&this.records.find(value=>value.needsRecovery)||this.records[0]).recordId);
    else {
      this.record=null;
      const empty=el('div','history-empty');
      empty.append(iconNode('history'),el('h3','','还没有整理记录'),el('p','','整理完成后，可以在这里查看变更、核对结果和预览撤销。'));
      $('history-content').replaceChildren(empty);$('history-warning').hidden=true;
      $('history-page').textContent='0 条记录';this.syncRecordControls();
    }
    this.modals.history.open();cue('open');
    revealRows($('history-content'),'.history-item');
  }
  async operationPreview(action) {
    if(this.store.busy||this.previewLoading||!this.record)return;
    this.previewLoading=true;this.plan=null;this.syncExecution();
    try {
      this.plan=await this.adapter.request(action,{runId:this.record.recordId});this.page=0;$('preview-ack').checked=false;
      await this.renderPlan();
      if(!$('history-dialog').open)return;
      await this.modals.history.close();this.modals.preview.open();cue('preview',$('preview-title'));revealRows($('preview-items'),'.preview-item');
    } finally {this.previewLoading=false;this.syncExecution();}
  }
  async showResult(batchId) {
    const record = await this.adapter.request('result.get',{batchId,offset:0,limit:PAGE_SIZE});
    this.updateRecords([record]);this.historyPage = 0;this.record = record;this.renderRecord();this.modals.history.open();
    requestAnimationFrame(()=>{
      if(this.record===record&&this.historyPage===0&&$('history-dialog').open)
        revealRenames($('history-content'));
    });
  }
  async recordPage(page,identifier = this.record?.recordId) {
    if (this.historyLoading || !identifier) return;
    this.historyLoading = true;this.syncRecordControls();
    try {
      const record = await this.adapter.request('history.get',{recordId:identifier,offset:Math.max(0,page)*PAGE_SIZE,limit:PAGE_SIZE});
      const direction=page>this.historyPage?12:-12;
      this.record = record;this.historyPage = Math.max(0,page);this.renderRecord();
      if($('history-dialog').open)revealRows($('history-content'),'.history-item',direction);
    } finally {
      if(this.record)$('history-record').value=this.record.recordId;
      this.historyLoading = false;this.syncRecordControls();
    }
  }
  renderRecord() {
    const record = this.record,root = $('history-content');root.replaceChildren();$('history-record').value = record.recordId;
    const warning = $('history-warning');warning.hidden = !record.issue && !record.historyError;warning.textContent = [record.issue,record.historyError && `本地历史保存失败：${record.historyError}。请导出本次记录。`].filter(Boolean).join(' ');
    const summary = el('section','history-summary');summary.append(el('h3','',record.title),el('p','',this.time(record.time)));
    const counts = el('div','result-counts');
    for (const [value,label] of [[record.success,'成功'],[record.skipped,'跳过'],[record.errors,'异常']]) {const cell = el('span');cell.append(el('strong','',String(value)),document.createTextNode(label));counts.append(cell);}summary.append(counts);
    summary.append(el('p','history-meta',`无需变更 ${record.unchanged} · 未匹配 ${record.unmatched} · 未执行 ${record.cancelled}`));
    const distribution = el('div','result-distribution');distribution.setAttribute('aria-hidden','true');
    const values = [[record.success,'success'],[record.skipped+record.unchanged+record.unmatched+record.cancelled,'skipped'],[record.errors,'error']],total = values.reduce((sum,[value]) => sum+value,0);
    for (const [value,tone] of values) {const part = el('span');part.dataset.tone = tone;part.style.width = `${total ? value/total*100 : 0}%`;distribution.append(part);}summary.append(distribution);root.append(summary);
    const items = el('ol','history-list');
    for (const item of record.items) {
      const row = el('li','history-item'),names = el('div'),tone = item.status === 'success' ? 'success' : ['error','blocked'].includes(item.status) ? 'error' : 'skipped';row.dataset.tone = tone;
      names.append(el('p','',item.source),el('small','',`→ ${item.target}`));names.title = `${item.sourcePath}\n${item.targetPath}`;
      if (item.error) names.append(el('p','history-error',item.error));
      row.append(iconNode(tone === 'error' ? 'alert' : tone === 'success' ? 'check' : 'minus'),names,el('span','history-state',item.state));items.append(row);
    }
    root.append(items);root.scrollTop = 0;
    $('history-page').textContent = `${record.itemCount} 项 · 第 ${this.historyPage+1} / ${Math.max(1,Math.ceil(record.itemCount/PAGE_SIZE))} 页`;this.syncRecordControls();
  }
  async exportRecord() {
    if (this.store.busy || this.historyLoading || !this.record) return;
    this.historyLoading = true;this.syncRecordControls();
    try {const result = await this.adapter.request('result.export',{recordId:this.record.recordId});if (!result.cancelled) this.toast('完整整理记录已导出',{tone:'success'});}
    finally {this.historyLoading = false;this.syncRecordControls();}
  }
}
