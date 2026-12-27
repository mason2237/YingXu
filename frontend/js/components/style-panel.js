import {swatches,isAccent,applyStudioTheme,studioDefaults} from '../studio-theme.js';
import {button,el,iconNode} from './icons.js';
import {changeName,completeDownload} from './outcomes.js';
import {sounds} from './interface-sounds.js';

const $=id=>document.getElementById(id);
export function mountStylePanel(appearance,effects) {
  const scene=$('style-settings'),color=$('style-color'),hex=$('style-hex');
  const quality=[...scene.querySelectorAll('[data-quality]')];
  const ranges=['frost','glow'].map(key=>[$('style-'+key),key]);
  let edits={},pending={},serial=Promise.resolve();
  const view=()=>({...appearance.state,...pending,...edits});
  const chips=swatches.map(([value,label])=>{
    const choice=button('','color-chip',()=>save({accent:value}));
    const spot=el('i');spot.style.background=value;spot.append(iconNode('check'));
    choice.append(spot,el('span','',label));choice.dataset.color=value;
    $('style-swatches').append(choice);
    return choice;
  });
  function display(state){
    const accent=state.accent.toLowerCase();
    color.value=accent;
    if(document.activeElement!==hex)hex.value=accent.toUpperCase();
    for(const chip of chips)chip.setAttribute('aria-pressed',String(chip.dataset.color===accent));
    for(const [range,key] of ranges){
      range.value=state[key];
      range.style.setProperty('--level',range.value+'%');
      range.nextElementSibling.textContent=range.value+'%';
      range.disabled=key==='frost'?!state.glassEnabled:state.lighting==='off';
    }
    $('style-note').hidden=state.glassEnabled&&state.lighting!=='off';
    $('style-note').textContent='在「外观」中开启液态玻璃或环境光影后即可调节。';
    for(const b of quality)b.setAttribute('aria-pressed',String(state.effectsMode===b.dataset.quality));
    const {effectsLevel:level,effectsReason:why}=document.documentElement.dataset;
    $('quality-live').textContent=effects.reduced?'已减少动态':level==='light'?'当前为轻量':'当前为精致';
    $('quality-explain').textContent=effects.reduced?'已遵循减少动态设置，保留静态提示。':
      why==='cpu'||why==='memory'?'根据设备配置自动降低特效，保留配色和操作提示。':
      why==='frames'?'检测到连续掉帧，已暂时降低特效，流畅度恢复后自动调整。':
      why!=='manual'?'按设备配置和操作流畅度调节特效。空闲时不持续检测。':
      level==='light'?'暂停实时折射、列表雾效和粒子，保留简短的状态过渡。':
      '按外观页的选择显示玻璃、光影和粒子。';
  }
  function sync(){const current=view();display(current);applyStudioTheme(current);}
  function save(patch){
    for(const key of Object.keys(patch))delete edits[key];
    Object.assign(pending,patch);
    sync();
    serial=serial.then(async()=>{
      await appearance.update(patch);
      for(const [key,value] of Object.entries(patch))if(pending[key]===value)delete pending[key];
      sync();
    });
  }
  for(const [range,key] of ranges){
    range.oninput=()=>{edits[key]=range.valueAsNumber;sync();};
    range.onchange=()=>save({[key]:range.valueAsNumber});
  }
  color.oninput=()=>{edits.accent=color.value;sync();};
  color.onchange=()=>save({accent:color.value});
  const parse=()=>('#'+hex.value.trim().replace(/^#/,'')).toLowerCase();
  hex.oninput=()=>{
    const v=parse();
    hex.setAttribute('aria-invalid',String(!isAccent(v)));
    if(isAccent(v)){edits.accent=v;sync();}
  };
  hex.onkeydown=event=>{
    if(event.key==='Enter'){event.preventDefault();hex.blur();}
    if(event.key==='Escape'){
      event.stopPropagation();event.preventDefault();delete edits.accent;
      hex.value=view().accent.toUpperCase();hex.blur();sync();
    }
  };
  hex.onblur=()=>{
    const v=parse();hex.removeAttribute('aria-invalid');
    if(isAccent(v)&&v!==(pending.accent||appearance.state.accent))save({accent:v});
    else {delete edits.accent;sync();}
    hex.value=view().accent.toUpperCase();
  };
  for(const b of quality)b.onclick=()=>save({effectsMode:b.dataset.quality});
  $('style-reset').onclick=()=>{edits={};save({...studioDefaults});};
  $('preview-rename').onclick=()=>{
    $('style-caption-title').textContent='整理完成';
    changeName($('style-filename'),'Harbor.03.CHS.srt','Harbor.S01E03.zh.srt');
    void sounds.play('save',{preview:true});
  };
  $('preview-download').onclick=()=>{
    $('style-caption-title').textContent='下载完成';
    $('style-filename').textContent='Harbor.S01E03.mkv';
    completeDownload($('style-mark'),scene.querySelector('.style-caption'));
    void sounds.play('finish',{preview:true});
  };
  $('appearance-dialog').addEventListener('close',()=>{edits={};sync();});
  return {sync};
}
