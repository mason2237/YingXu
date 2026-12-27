import {button,el} from './icons.js';
import {animateOnce,reveal} from './interaction.js';
import {accent} from './feedback-cues.js';
import {sounds,soundDefaults,soundGroups,soundLabels} from './interface-sounds.js';

const $=id=>document.getElementById(id);
const glyphs=['panel','check','plus','minus','folder','x','search','check',
  'transfer','pause','play','inbox','pair','preview','disk','undo','checklist','alert','spark','alert'];

export function mountSoundPanel(save){
  const dialog=$('appearance-dialog'),panel=$('sound-settings'),visual=$('visual-settings');
  const mode=$('sound-mode'),volume=$('sound-volume'),master=$('ui-sounds');
  const library=$('sound-library'),replay=$('sound-replay'),shortcut=$('sound-shortcut');
  const front=$('sound-wave').querySelector('.sound-played'),back=$('sound-wave').querySelector('.sound-trace');
  const entries=new Map(),keys=soundGroups.flatMap(([,group])=>group);
  const packs=[...$('sound-packs').querySelectorAll('[data-pack]')];
  let pack=soundDefaults.soundPack,current='finish',sequence=0,drawing=0,dragging=false,hydrated=false;
  let playhead=null;
  const audible=()=>master.checked&&volume.valueAsNumber>0;
  function update(){
    const value=volume.valueAsNumber;
    const quiet=mode.value==='essential';
    $('sound-percent').textContent=value+'%';
    volume.style.setProperty('--level',value+'%');
    mode.disabled=volume.disabled=!master.checked;
    replay.disabled=!audible();
    const summary=audible()?(quiet?'仅重要提示':'完整反馈')+' · '+value+'%':'已静音';
    if($('sound-summary').textContent!==summary)$('sound-summary').textContent=summary;
    $('sound-help').textContent=!master.checked?'音效已关闭。开启后可试听。':
      !value?'音量为零。调高音量后可试听。':
      quiet?'仅自动播放四种重要提示，所有音效都可试听。':'点击任一音效试听。音量只影响映序。';
    panel.dataset.pack=pack;
    for(const btn of packs)btn.setAttribute('aria-pressed',String(btn.dataset.pack===pack));
    sounds.configure({sounds:master.checked,soundPack:pack,soundMode:mode.value,soundVolume:value});
  }
  function sync(next){
    const value={...soundDefaults,...next};
    const changed=pack!==value.soundPack;
    if(hydrated&&!changed&&master.checked===value.sounds&&mode.value===value.soundMode&&
        (dragging||volume.valueAsNumber===value.soundVolume))return;
    if(changed){stop();pack=value.soundPack;}
    master.checked=value.sounds;mode.value=value.soundMode;
    if(!dragging)volume.value=value.soundVolume;
    if(!hydrated){
      hydrated=true;shortcut.hidden=false;$('look-sounds').parentElement.hidden=false;
    }
    update();
    if(changed&&dialog.open&&!panel.hidden)void display(current);
  }
  function stop(){
    sequence++;playhead?.cancel();playhead=null;front.style.removeProperty("clip-path");sounds.stopPreview();
  }
  async function display(key){
    const ticket=++drawing;
    current=key;
    for(const [name,btn] of entries)btn.setAttribute('aria-pressed',String(key===name));
    $('sound-title').textContent=soundLabels[key];
    $('sound-index').textContent=String(keys.indexOf(key)+1).padStart(2,'0')+' / '+keys.length;
    const tone=['review','confirm'].includes(key)?'review':key==='error'?'error':
      ['match','finish','ready','save'].includes(key)?'success':'normal';
    panel.dataset.tone=tone;
    const sample=await sounds.waveform(key);
    if(ticket!==drawing)return;
    $('sound-time').textContent=sample?sample.ms+' ms':'—';
    const path=sample?.values.map((value,index)=>{
      const h=Math.round(value*34)+1;
      return 'M'+(index*4+2)+' '+(40-h)+'v'+(2*h);
    }).join(' ')||'M0 40H272';
    back.setAttribute('d',path);front.setAttribute('d',path);
    if(!sample&&audible())$('sound-help').textContent='暂时无法播放，请检查音频设备或程序文件。';
  }
  async function listen(key){
    stop();
    const ticket=sequence;
    if(key!==current||!back.hasAttribute('d'))void display(key);
    const btn=entries.get(key);
    accent(key,btn.querySelector('span'));
    if(!audible())return;
    update();
    const played=await sounds.play(key,{preview:true,onStart:clip=>{
      if(ticket!==sequence||panel.hidden||!dialog.open)return;
      front.style.clipPath='inset(0)';
      playhead=animateOnce(front,[{clipPath:'inset(0 100% 0 0)'},{clipPath:'inset(0 0% 0 0)'}],
        {duration:clip.duration*1000,easing:'linear'});
      accent(key,replay);
    }});
    if(ticket===sequence&&!played&&audible())$('sound-help').textContent='暂时无法播放，请检查音频设备或程序文件。';
  }
  const pages={visuals:visual,sounds:panel,style:$('style-settings')};
  function switchPage(name){
    if(!pages[name].hidden)return;
    stop();
    const on=name==='sounds';
    for(const [k,page] of Object.entries(pages)){
      page.hidden=k!==name;
      $('look-'+k).setAttribute('aria-pressed',String(k===name));
    }
    dialog.scrollTop=0;
    if(on){
      if(!entries.size){
        let index=0;
        for(const [label,group] of soundGroups){
          const section=el('section','sound-family'),row=el('div','sound-keys');
          const heading=el('h3','',label);
          for(const key of group){
            const btn=button(soundLabels[key],'sound-key',()=>listen(key),glyphs[index++]);
            btn.dataset.cue=key;
            entries.set(key,btn);row.append(btn);
          }
          section.append(heading,row);library.append(section);
        }
      }
      update();void display(current);
    }
    reveal(pages[name],name==='visuals'?-7:7);
  }
  for(const name of Object.keys(pages))$('look-'+name).onclick=()=>switchPage(name);
  shortcut.onclick=()=>{switchPage('sounds');$('look-sounds').focus({preventScroll:true});};
  for(const btn of packs)btn.onclick=()=>{
    if(pack===btn.dataset.pack)return void listen(current);
    stop();pack=btn.dataset.pack;update();
    void display(current);
    if(audible())void listen(current);
    save({soundPack:pack});
  };
  replay.onclick=()=>listen(current);
  dialog.addEventListener('close',()=>{stop();drawing++;});
  master.onchange=()=>{
    stop();update();
    if(master.checked&&audible())void sounds.play('enable',{preview:true});
    save({sounds:master.checked});
  };
  mode.onchange=()=>{stop();update();save({soundMode:mode.value});};
  volume.oninput=()=>{dragging=true;update();};
  function commitLevel(){
    dragging=false;update();save({soundVolume:volume.valueAsNumber});
  }
  volume.onchange=commitLevel;
  volume.onblur=()=>{if(dragging)commitLevel();};
  return {sync};
}
