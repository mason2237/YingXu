import {el, iconNode, badge, language, button} from './icons.js';
import {stateOf} from '../model.js';
import {perform} from './interaction.js';

const actionViews = new WeakMap();
// Keep real buttons stable so Lens bodies/focus survive selection and review.
function renderActions(host, row, handlers) {
  let view = actionViews.get(host);
  if (!view) {
    view = {row, handlers};
    const actions = el('div', 'detail-actions');
    view.main = button('', 'secondary', () => perform(view.main,()=>view.row?.state === '需确认' ? view.handlers.confirm() : view.handlers.candidates()));
    view.skip = button('', 'secondary', () => perform(view.skip,()=>view.handlers.mutate('review.skip', {skipped: view.row?.state !== '已跳过'})));
    view.online = button('在线查找此视频', 'subtle-button online-current', () => perform(view.online,()=>view.handlers.online?.(view.row.rowId)), 'search');
    view.online.id='inspector-online';
    actions.append(view.main, view.skip, view.online); host.replaceChildren(actions); actionViews.set(host, view);
  }
  view.row = row; view.handlers = handlers; host.hidden = !row;
  for (const control of [view.main, view.skip]) control.disabled = !row;
  view.online.hidden = !handlers.online;view.online.disabled = !row;
  if (!row) return;
  const pending = row.state === '需确认', skipped = row.state === '已跳过';
  const primary=pending||row.embeddedSatisfied||(!row.subtitles.length&&row.importedCandidateCount>0);
  view.main.classList.toggle('primary', primary); view.main.classList.toggle('secondary', !primary);
  const mainText=pending?(handlers.previewAfter?'确认并预览':'确认匹配'):row.subtitles.length?'更换字幕':'选择外挂字幕';
  for (const [control, label, symbol] of [[view.main, mainText, pending ? 'check' : 'pair'], [view.skip, skipped ? '恢复审阅' : '跳过', skipped ? 'undo' : 'minus']]) {
    if (control.dataset.actionLabel !== label) {
      control.dataset.actionLabel = label; control.replaceChildren(iconNode(symbol), document.createTextNode(label));
    }
  }
  view.main.title=pending?'只确认当前匹配，确认整理后才会修改文件':'可选择已下载或扫描到的字幕，保留内嵌字幕';
}

export function renderInspector(host, row, {mutate, candidates, copy, reveal, online, actionsHost, error = '', retry, quality,identity,confirm,previewAfter=false}) {
  host.replaceChildren();
  renderActions(actionsHost, row, {mutate, candidates, online,previewAfter,confirm:confirm||(()=>mutate('review.confirm'))});
  if (!row) {
    const empty = el('div','inspector-empty');
    empty.append(iconNode(error ? 'alert' : 'brand'),el('p','subtle-text',error ? `这项详情暂未载入。${error}` : '选择一个视频，查看字幕和目标名称。'));
    if (error && retry) empty.append(button('重试详情','secondary',retry,'refresh'));
    host.append(empty);return;
  }
  const header = el('section'); header.append(el('span', 'detail-label', `视频 · ${row.video.extension.slice(1).toUpperCase()}`), el('h3', 'detail-video', row.video.name));
  const state = el('div', 'detail-status'); state.append(badge(stateOf(row)), el('span', '', row.episode)); header.append(state); host.append(header);
  identity?.(host,row);
  if (row.warnings.length) {const warning = el('div', 'notice warning'); warning.style.marginTop = '17px'; warning.append(iconNode('alert'), document.createTextNode(row.warnings[0].message)); host.append(warning);}
  let embedded;
  if (row.embedded?.status) {
    embedded = el('details','detail-section embedded-details');
    const accepted=new Set(row.embedded.acceptedTrackIds);
    const tracks=[...row.embedded.tracks].sort((a,b)=>Number(accepted.has(b.trackId))-Number(accepted.has(a.trackId)));
    if(row.embeddedSatisfied){
      const languages=[...new Set(tracks.filter(t=>accepted.has(t.trackId)).map(t=>t.language))];
      const line=el('div','embedded-summary');
      line.append(iconNode('check'),el('span','','视频内字幕'),...languages.slice(0,3).map(label=>el('strong','',label)));
      header.append(line);
    }
    embedded.append(el('summary','',`视频内字幕${tracks.length ? ` · ${tracks.length} 轨` : ''}${row.embeddedSatisfied?' · 语言符合':''}`));
    embedded.open=!tracks.length&&!row.subtitles.length&&!row.importedCandidateCount;
    embedded.append(el('p','subtle-text',row.embeddedSatisfied ? '内嵌字幕符合语言要求，也可以另选外挂字幕。' : row.embedded.ignored ? '当前使用外挂字幕，原有轨道已保留。' : row.embedded.reason));
    for (const track of row.embedded.tracks) {
      const card = el('article','subtitle-detail embedded-track');
      const heading = el('header');heading.append(language(track.language),el('span','',row.embedded.acceptedTrackIds.includes(track.trackId) ? '语言符合' : track.ambiguous ? '标注冲突' : '未按此轨通过'));
      const original=[track.declaredLanguage,track.title].filter(Boolean).join(' / ');
      card.append(heading,el('p','',original || track.language),el('small','subtle-text',[track.codec,track.kind === 'bitmap' ? '图片字幕' : '文字字幕',track.default ? '默认轨' : '',track.forced ? '强制/片段' : '',track.commentary ? '评论字幕' : '',track.languageSource.includes('title') ? '语言参考轨道标题' : ''].filter(Boolean).join(' · ')));
      embedded.append(card);
    }
    embedded.append(el('small','subtle-text',`当前要求：${row.embedded.policyLabel} · 可在扫描选项中调整`));
  }
  const subtitles = el('section', 'detail-section'); const heading = el('div', 'detail-section-title');
  heading.append(el('h3', '', `外挂字幕${row.subtitles.length ? ` · ${row.subtitles.length}` : ''}`));
  if (row.subtitles.length||row.importedCandidateCount) heading.append(button(row.subtitles.length?'查看候选':`已下载 ${row.importedCandidateCount} 份`, 'compare-link', e=>perform(e.currentTarget,candidates), 'compare'));subtitles.append(heading);
  if (!row.subtitles.length) subtitles.append(el('p', 'subtle-text', row.importedCandidateCount ? '点击「选择外挂字幕」使用已下载的版本。' : row.embeddedSatisfied ? '已有符合要求的内嵌字幕。另选外挂不会修改视频。' : '还没有找到合适的字幕。你可以从候选中人工选择。'));
  for (const sub of row.subtitles) {
    const item = el('article', 'subtitle-detail'); const title = el('header');
    title.append(language(sub.variantLabel || sub.language), el('span', '', sub.imported ? `在线导入 · ${sub.confirmed ? '已核对' : '待核对'}` : sub.manual ? '人工指定' : '自动匹配'));
    const remove = button('', 'icon-button small', () => mutate('review.remove', {subtitleId: sub.subtitleId}), 'x');
    remove.setAttribute('aria-label', `移除${sub.language}字幕关联`); remove.title = '仅移除本次关联，不删除文件'; title.append(remove);
    item.append(title, el('p', '', sub.name));
    const target = el('div', 'target-block'); const label = el('span'); label.append(iconNode('arrow'), document.createTextNode('整理后'));
    target.append(label, el('p', '', sub.targetName)); item.append(target);
    if(quality){const panel=el('div','subtitle-quality');quality(panel,sub);item.append(panel);}
    subtitles.append(item);
  }
  if(row.embedded?.satisfied&&!row.embeddedSatisfied)subtitles.append(button('改用已有内嵌字幕','subtle-button',()=>mutate('review.embedded',{use:true}),'undo'));
  host.append(subtitles);
  if(embedded)host.append(embedded);
  const basis = el('section', 'detail-section'); basis.append(el('div', 'detail-section-title')); basis.firstChild.append(el('h3', '', '匹配依据'));
  const list = el('ul', 'basis-list');
  for (const text of row.basis) {const li = el('li'); li.append(iconNode(row.state === '需确认' ? 'alert' : 'check'), document.createTextNode(text)); list.append(li);}
  if (row.subtitles.some(sub => sub.manual)) {const li = el('li'); li.append(iconNode('compare'), document.createTextNode('人工指定保留原评分，确认后才纳入整理计划')); list.append(li);}
  basis.append(list); host.append(basis);
  const details = el('details', 'path-details'); details.append(el('summary', '', '完整路径与名称'));
  details.append(el('p', '', row.video.displayPath));
  const copyName = button('复制视频名称', 'subtle-button', () => copy(row.video.name,row.video.fileId), 'copy'); details.append(copyName);
  if (reveal) details.append(button('打开文件位置','subtle-button',() => reveal(row.video.fileId),'folder'));
  for (const sub of row.subtitles) {details.append(el('p', '', `原位置：${sub.displayPath}`), el('p', '', `目标位置：${sub.targetPath}`));}
  host.append(details);
}
