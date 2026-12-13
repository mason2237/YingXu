import {el,button} from './icons.js';
import {bytes} from './transfer-selection.js';

export function remaining(seconds){
  if(!Number.isFinite(seconds)||seconds<0)return '估算中';
  if(seconds<60)return seconds<1?'即将完成':Math.ceil(seconds)+' 秒';
  const min=Math.ceil(seconds/60);
  if(min<60)return min+' 分钟';
  if(min>=1440)return Math.floor(min/1440)+' 天 '+Math.floor(min%1440/60)+' 小时';
  return Math.floor(min/60)+' 小时 '+(min%60?min%60+' 分钟':'');
}

export function sample(history,batch,now=Math.floor(performance.now()/1000)){
  const key=batch.id;
  if(!batch.bt){history.delete(key);return;}
  const points=history.get(key)||[];
  while(points.length&&points[0].time<=now-60)points.shift();
  if(points.at(-1)?.time===now)points.pop();
  points.push({time:now,speed:Math.max(0,batch.speed)});
  history.set(key,points);
}

function plot(canvas,points){
  if(!points?.length)return;
  const ctx=canvas.getContext('2d'),w=canvas.width,h=canvas.height;
  const color=getComputedStyle(canvas).getPropertyValue('--blue').trim()||'#3375ee';
  const peak=Math.max(1024,...points.map(p=>p.speed));
  const span=Math.max(1,points.at(-1).time-points[0].time);
  const start=points.at(-1).time-span;
  ctx.clearRect(0,0,w,h);
  ctx.strokeStyle=color;ctx.globalAlpha=.14;ctx.lineWidth=1.5;
  for(const y of [7,h/2,h-7]){
    ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(w,y);ctx.stroke();
  }
  ctx.globalAlpha=1;
  const gradient=ctx.createLinearGradient(0,0,0,h);
  gradient.addColorStop(0,color);gradient.addColorStop(1,'transparent');
  let x,y,last;
  for(const point of points){
    const px=5+(point.time-start)*(w-10)/span,py=h-7-point.speed*(h-16)/peak;
    if(last!=null&&point.time-last<=2){
      ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(px,py);ctx.lineTo(px,h);ctx.lineTo(x,h);ctx.closePath();
      ctx.fillStyle=gradient;ctx.globalAlpha=.2;ctx.fill();
      ctx.globalAlpha=1;ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(px,py);ctx.lineWidth=3;ctx.stroke();
    }
    x=px;y=py;last=point.time;
  }
  ctx.beginPath();ctx.arc(x,y,5,0,Math.PI*2);ctx.fillStyle=color;ctx.fill();
  canvas.setAttribute('aria-label','最近一分钟下载速度，峰值 '+bytes(Math.max(...points.map(p=>p.speed)))+'/s');
}

// Reuse the same canvas during updates. Values come directly from the active
// torrent. A connected seeder is a peer with all the pieces, not a tracker estimate.
export function monitor(detailed=false){
  const root=el('div',detailed?'bt-monitor detail':'bt-monitor'),stats=el('div','bt-stats');
  const graph=el('div','bt-chart'),canvas=el('canvas'),caption=el('small');
  canvas.width=detailed?820:420;canvas.height=detailed?152:78;
  canvas.setAttribute('role','img');
  graph.append(canvas,caption);
  let history=[],normal='',position=null;
  const cursor=el('i','bt-cursor');
  cursor.hidden=true;graph.append(cursor);
  canvas.tabIndex=0;
  canvas.title='移动指针或按左右方向键查看采样速度';
  function inspect(x){
    position=x;
    if(x===null||!history.length){cursor.hidden=true;caption.textContent=normal;return;}
    const last=history.at(-1).time,span=Math.max(1,last-history[0].time);
    const delta=point=>Math.abs((last-point.time)/span-(1-x));
    const p=history.reduce((a,b)=>delta(a)<delta(b)?a:b);
    cursor.hidden=false;cursor.style.left=100*(1-(last-p.time)/span)+'%';
    caption.textContent=(last===p.time?'当前':(last-p.time)+' 秒前')+' · '+bytes(p.speed)+'/s';
  }
  canvas.onpointermove=e=>inspect(Math.min(1,Math.max(0,e.offsetX/canvas.clientWidth)));
  canvas.onpointerleave=canvas.onblur=()=>inspect(null);
  canvas.onkeydown=e=>{
    if(e.key==='Escape'){inspect(null);return;}
    if(!['ArrowLeft','ArrowRight'].includes(e.key))return;
    e.preventDefault();e.stopPropagation();
    inspect(Math.min(1,Math.max(0,(position??1)+(e.key==='ArrowLeft'?-1:1)/Math.max(1,history.length-1))));
  };
  const values=['下载速度','已连节点','其中做种','预计剩余'].map(name=>{
    const cell=el('div'),value=el('strong');
    cell.append(el('small','',name),value);stats.append(cell);return value;
  });
  const extra=el('p','bt-extra'),tip=el('p','bt-tip');
  root.append(stats,graph);
  if(detailed)root.append(extra,tip);
  function render(b,points,tuning){
    root.hidden=!b?.bt;
    if(!b?.bt)return;
    const bt=b.bt;
    values[0].textContent=bytes(b.speed)+'/s';
    values[1].textContent=bt.peers;
    values[2].textContent=bt.seeds;
    values[3].textContent=remaining(b.speed?bt.eta:-1);
    plot(canvas,points);
    const peak=Math.max(0,...(points||[]).map(p=>p.speed));
    const elapsed=points?.length?(points.at(-1).time-points[0].time+1):0;
    history=points||[];normal='近 '+elapsed+' 秒 · 峰值 '+bytes(peak)+'/s';
    inspect(position);
    if(!detailed)return;
    extra.textContent='已知节点 '+bt.known+' · 补充搜索 '+bt.searches+' 次 · 本次上传 '+bytes(bt.uploaded);
    tip.textContent=b.note||(!bt.peers?'正在找节点。若一直没有连接，可以在 BT 设置里补充公共 Tracker。':
      !bt.seeds?'当前连接中还没有完整做种者，其他节点仍可能提供所需分块。':
      b.speed<128*1024?'已连到做种者，当前速度较低。对方带宽和可用分块也会影响速度。':'已连接做种者，正在传输。');
    if(tuning?.shareKiB)extra.textContent+=' · 总上传上限 '+tuning.shareKiB+' KiB/s';
  }
  return {root,render};
}

export function tuningDialog({state,body,actions,save,cancel,run}){
  const trackers=el('input'),share=el('select'),status=el('p','bt-source');
  trackers.type='checkbox';trackers.checked=state.public;trackers.id='bt-public';trackers.setAttribute('role','switch');
  share.id='bt-share';share.setAttribute('aria-label','下载时的总上传上限');
  for(const n of [0,32,64,128,256])share.add(new Option(n?n+' KiB/s':'关闭上传',String(n)));
  share.value=String(state.shareKiB);
  function line(title,desc,control){
    const label=el('label','bt-option'),copy=el('div');
    copy.append(el('strong','',title),el('p','',desc));
    label.append(copy,control);body.append(label);
  }
  line('补充公共 Tracker','最多增加 8 个节点发现服务，会向它们发送公网 IP 和资源哈希。开启后从 GitHub 更新可用列表，失败时使用本地列表。',trackers);
  line('下载时分享分块','仅在有权分享时开启。所有 BT 任务共用此上传上限，完成后停止做种。',share);
  body.append(status);
  const apply=button('保存设置','primary',run(async()=>{
    apply.disabled=true;
    try{await save({public:trackers.checked,shareKiB:Number(share.value),confirmed:true});}
    finally{apply.disabled=false;}
  }),'check');
  actions.append(button('取消','secondary',cancel),apply);
  function update(current){
    const text={builtin:'内置列表',cached:'已缓存',checking:'正在更新',updated:'已更新',fallback:'更新失败，使用内置列表',stale:'更新失败，保留缓存'};
    status.textContent=current.status==='saved'?'已保存，下载引擎启动时自动应用。':current.public?'公共 Tracker · '+current.count+' 个 · '+text[current.status]:'默认仅使用资源自带的 Tracker 和内置节点发现。';
  }
  update(state);
  return update;
}
