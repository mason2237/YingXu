import {button,el,iconNode} from './icons.js';
import {cue} from './feedback-cues.js';

const $ = name => document.getElementById('duplicates-'+name);
const pageSize = 20;
function bytes(size) {
  const unit = Math.min(4, Math.floor(Math.log2(Math.max(1,size)) / 10));
  return (size / 1024**unit).toFixed(unit ? 2 : 0)+' '+['B','KiB','MiB','GiB','TiB'][unit];
}
export function mountDuplicates({adapter,store,dialogs,toast}) {
  const dialog=$('dialog'), list=$('list'), start=$('start'), videos=$('videos');
  let running=false, stopping=false, taskId=null, report=null, offset=0, epoch=0;
  const status=(text,count='')=>{$('status').textContent=text;$('count').textContent=count;};
  const empty=(text,icon='copy')=>{
    const box=el('div','duplicate-empty');
    box.append(iconNode(icon),el('strong','',text));
    list.replaceChildren(box);
  };
  function ready() {
    $('progress').hidden=!running;
    start.textContent=stopping?'正在停止…':running?'停止查重':report?'重新查重':'开始查重';
    start.disabled=stopping;
    videos.disabled=running;
  }
  function reset() {
    epoch++;report=null;offset=0;
    $('paging').hidden=true;
    status('检查范围',videos.checked?'本地字幕与视频':'本地字幕');
    $('hint').hidden=!videos.checked;
    empty('内容相同的文件会在这里分组显示');
    ready();
  }
  function problem(error) {
    status(error.code==='CANCELLED'?'查重已停止':'查重未完成');
    empty(error.code==='CANCELLED'?'所有文件保持原样':error.message);
  }
  async function page(position) {
    const ticket=++epoch;
    const active=report;
    $('previous').disabled=$('next').disabled=true;
    try {
      const result=await adapter.request('duplicates.page',store.params({
        reportId:active.reportId, offset:position, limit:pageSize
      }));
      if (ticket!==epoch || !dialog.open) return;
      const fragment=document.createDocumentFragment();
      let group=0;
      for(const row of result.rows) {
        if (row.group!==group) {
          group=row.group;
          const title=el('div','duplicate-label');
          title.append(el('b','',String(group).padStart(2,'0')),
            el('strong','',row.kind==='video'?'视频':'字幕'),
            el('span','',row.copies+' 个文件'),el('span','',bytes(row.size)));
          fragment.append(title);
        }
        const item=el('div','duplicate-item');
        const text=el('div');
        text.translate=false;
        const name=el('strong','',row.name), path=el('span','',row.displayPath);
        name.dir=path.dir='auto';
        text.append(name,path);
        const open=button('','icon-button',async()=>{
          open.disabled=true;
          try { await adapter.request('file.reveal',{fileId:row.fileId}); }
          catch(error) { toast(error.message,{tone:'error'}); }
          finally {open.disabled=false;}
        },'folder');
        open.title='在文件夹中显示';open.setAttribute('aria-label',open.title);
        item.append(text,open);fragment.append(item);
      }
      list.replaceChildren(fragment);list.scrollTop=0;
      offset=position;
      $('previous').disabled=!offset;
      $('next').disabled=offset+result.rows.length>=result.total;
      $('page').textContent=(1+Math.floor(offset/pageSize))+' / '+Math.ceil(result.total/pageSize);
      $('paging').hidden=result.total<=pageSize;
    } catch(error) {
      if(ticket===epoch && dialog.open) { $('paging').hidden=true;problem(error); }
    }
  }
  async function stop() {
    if (!running || stopping) return;
    stopping=true;ready();
    if(taskId) await cancel(taskId);
  }
  async function cancel(jobId) {
    try {await adapter.start('job.stop',{jobId});}
    catch(error) {
      if(taskId!==jobId || error.code==='NOT_FOUND')return;
      stopping=false;ready();toast(error.message,{tone:'error'});
    }
  }
  async function run() {
    if(running) return stop();
    reset();running=true;ready();
    $('progress').removeAttribute('value');
    empty('正在核对文件内容…','search');
    status('正在查找重复文件…');
    try {
      const started=await adapter.start('duplicates.start',store.params({includeVideos:videos.checked}));
      taskId=started.jobId;
      const result=adapter.waitJob(taskId);
      if(stopping) void cancel(taskId);
      report=await result;
      if(!dialog.open)return;
      status(report.groups+' 组重复文件 · '+report.total+' 个文件',
        '已检查 '+report.examined+' 个 · 跳过 '+report.ignored+' 个');
      if (report.total) await page(0);
      else empty('未发现内容相同的文件','check');
      if(dialog.open)cue('ready', $('status'));
    } catch(error) { if(dialog.open)problem(error); }
    finally {taskId=null;running=false;stopping=false;ready();}
  }
  adapter.addEventListener('backend',({detail:{job,busy}})=>{
    if(!running || !dialog.open || !busy || job?.kind!=='duplicates' || (taskId && taskId!==job.jobId))return;
    status(job.phase==='sizes'?'核对文件大小':'核对文件内容',job.total?job.done+' / '+job.total:'');
    if(job.total){$('progress').max=job.total;$('progress').value=job.done;}
  });
  $('button').addEventListener('click',()=>{
    if(running || !store.summary.scanId)return;
    videos.checked=false;reset();
    dialogs.open('duplicates',$('button'));
  });
  videos.addEventListener('change',reset);
  start.addEventListener('click',run);
  $('previous').addEventListener('click',()=>page(Math.max(0,offset-pageSize)));
  $('next').addEventListener('click',()=>page(offset+pageSize));
  dialog.addEventListener('close',()=>{epoch++;void stop();list.replaceChildren();});
}
