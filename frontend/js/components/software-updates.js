import {cue} from './feedback-cues.js';

const $=key=>document.getElementById('updates-'+key);
const issues={
  network:'连接 GitHub 失败，请检查网络后重试。',
  limit:'发布服务暂时限制请求，请稍后重试。',
  metadata:'未找到可验证的 Windows 正式版，请查看发布说明。',
  timeout:'连接或准备超时，请稍后重试。',
  storage:'请检查剩余空间和程序目录的写入权限。',
  integrity:'安装包未通过校验，已阻止安装。请重新下载。',
  busy:'任务仍在运行或查找字幕窗口未关闭，请处理后重试。',
  mixed:'程序目录中有额外文件或文件已改动。为保护这些文件，请从发布页下载并解压到新目录。',
  install:'安装没有完成，当前版本仍可使用。请关闭占用程序的窗口后重试。',
};
const names={
  idle:'查看可用更新',pending:'有可用更新',checking:'正在检查新版本…',available:'发现新版本',current:'已是最新版本',
  downloading:'正在下载并校验…',ready:'已下载并通过校验',downloadError:'下载未完成',error:'无法检查更新',
  skipped:'已跳过此版本',preparing:'正在核对安装文件…',installing:'正在重启映序…',
};
const mb=n=>(n/1048576).toFixed(1)+' MB';
export function mountSoftwareUpdates({api,dialogs,store,toast}){
  const dialog=$('dialog'),button=$('button'),primary=$('do'),alt=$('alt');
  let state,confirm=false,lastPhase=null;
  const handle=async(op,value)=>{
    try{draw(await api.action(op,value));}
    catch{toast('软件更新服务暂不可用。',{tone:'error'});if(state)draw(state);}
  };
  function draw(s){
    state=s;
    const {phase,issue,current,latest,bytes,size,packaged}=s;
    const progress=phase==='downloading',installing=['preparing','installing'].includes(phase);
    const running=installing||progress||phase==='checking';
    const status=phase==='current'&&current!==latest?'本地版本高于公开版':names[phase];
    const available=['available','downloading','downloadError','ready','preparing','installing'].includes(phase);
    button.hidden=false;
    button.querySelector('i').hidden=!available&&phase!=='pending';
    button.title=available||phase==='pending'?'有可用更新':'软件更新';
    if(phase!=='ready'||issue)confirm=false;
    $('version').textContent='v'+current+(available||phase==='pending'?'   →   v'+latest:'');
    $('state').textContent=phase==='ready'&&issue?'暂未安装':status;
    $('size').textContent=available&&size?(progress?mb(bytes)+' / ':'')+mb(size):'';
    $('progress').hidden=!(progress||installing||phase==='checking');
    if(progress&&size){$('progress').max=size;$('progress').value=bytes;}
    else $('progress').removeAttribute('value');
    const details={
      idle:'更新来自映序的 GitHub 发布页。只检查版本，不会上传片库或账号信息。',
      checking:'正在读取正式发布信息，请稍候。',
      pending:'检查更新后将重新确认发布信息，已下载的完整安装包可以复用。',
      current:current!==latest?'不会安装比当前版本更早的发布包。':'当前使用的是最新正式版。',
      available:packaged?'下载后会核对文件大小和 SHA-256 校验值。':'开发环境只检查版本，请在便携版内安装。',
      ready:'重启后切换新版，旧程序会留在同一位置的备份文件夹中。',
      skipped:'下次发布更高版本时再提示。手动检查可重新显示此版本。',
      downloading:'可以关闭这个窗口，映序会继续在后台下载。',
      preparing:'正在检查安装目录并解压到独立文件夹，请保持映序运行。',
      installing:'正在保留原程序并启动新版。'
    };
    $('detail').textContent=issues[issue]||details[phase]||'请稍后重试。';
    dialog.dataset.issue=String(!!issue);
    $('last').hidden=!s.lastInstall;
    $('last').replaceChildren();
    if(s.lastInstall){
      const label=s.lastInstall==='success'?(s.backup?'已保留旧版':'上次更新成功'):
        s.lastInstall==='rollback'?'新版未正常启动，已回退到旧版。':'上次安装未完成，已保留原版。';
      $('last').append(document.createTextNode(label));
      if(s.backup){const path=document.createElement('bdi');path.translate=false;path.textContent=s.backup;$('last').append(path);}
    }
    $('auto').checked=s.auto;$('download').checked=s.download;
    $('auto').disabled=running;$('download').disabled=running||!s.auto;
    const t=new Date(s.checkedAt),pad=n=>String(n).padStart(2,'0');
    $('checked').textContent=s.checkedAt?'上次检查 '+pad(t.getMonth()+1)+'-'+pad(t.getDate())+' '+
      pad(t.getHours())+':'+pad(t.getMinutes()):'尚未检查';
    $('approval').hidden=!confirm;
    primary.disabled=installing||phase==='checking';
    primary.textContent=progress?'取消下载':phase==='ready'?(confirm?'确认重启':'安装并重启'):
      installing?'正在准备…':phase==='checking'?'检查中…':phase==='downloadError'?'重新下载':
      phase==='available'?(packaged?'下载更新':'发布说明'):'检查更新';
    alt.hidden=!(confirm||['available','downloadError'].includes(phase));
    alt.textContent=confirm?'返回':'跳过此版本';
    if(phase!==lastPhase&&lastPhase&&dialog.open){
      if(phase==='ready'&&!issue)cue('ready',$('state'));
      else if(issue)cue('error',$('state'));
    }
    lastPhase=phase;
  }
  button.onclick=()=>{confirm=false;if(state)draw(state);dialogs.open('updates',button);void handle('state');};
  dialog.addEventListener('close',()=>{confirm=false;});
  $('auto').onchange=()=>handle('auto',$('auto').checked);
  $('download').onchange=()=>handle('downloadAutomatically',$('download').checked);
  $('notes').onclick=()=>handle('notes');
  alt.onclick=()=>{if(confirm){confirm=false;draw(state);}else void handle('skip');};
  primary.onclick=()=>{
    if(!state)return;
    if(state.phase==='ready'){
      if(store.busy){draw({...state,issue:'busy'});return;}
      if(!confirm){confirm=true;draw({...state,issue:''});cue('confirm',$('approval'));return;}
      primary.disabled=true;alt.disabled=true;
      void handle('install').finally(()=>{alt.disabled=false;});
      return;
    }
    if(state.phase==='downloading')void handle('cancel');
    else if(['available','downloadError'].includes(state.phase))void handle(state.packaged?'download':'notes');
    else void handle('check');
  };
  const unsubscribe=api.subscribe(draw);
  window.addEventListener('pagehide',unsubscribe,{once:true});
  void handle('state');
}
