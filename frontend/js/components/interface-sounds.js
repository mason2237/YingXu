// A single, lazy audio graph for both application windows. No media elements,
// global volume changes, continuous sources or dependence on network access.
export const soundGroups=[
  ['基础操作', ['navigate','select','enable','disable']],
  ['窗口与扫描', ['open','close','scan','ready']],
  ['下载任务', ['enqueue','pause','resume','import']],
  ['字幕审阅', ['match','preview','save','undo']],
  ['重要提示', ['confirm','review','finish','error']],
];
export const soundLabels={
  navigate:'切换页面',select:'选中项目',enable:'开启开关',disable:'关闭开关',
  open:'展开面板',close:'收起面板',scan:'开始扫描',ready:'扫描结束',
  enqueue:'加入队列',pause:'暂停任务',resume:'继续任务',import:'导入字幕',
  match:'配对成功',preview:'预览变更',save:'保存成功',undo:'撤销操作',
  confirm:'需要确认',review:'需要处理',finish:'整批完成',error:'操作失败',
};
const important=new Set(['confirm','review','finish','error']);
const small=new Set(['navigate','select','enable','disable','open','close']);
const priority=key=>key==='error'?4:important.has(key)?3:small.has(key)?1:2;
export const soundDefaults={sounds:true,soundMode:'full',soundVolume:50,soundPack:'classic'};

export function interfaceSounds(api){
  let settings={...soundDefaults,sounds:false},context,master,bank,active,request=0,idle,retire,disposed=false;
  let last=null;
  const decoded=new Map();
  const enabled=()=>settings.sounds&&settings.soundVolume>0;
  const accepts=(key,preview)=>!disposed&&enabled()&&Object.hasOwn(soundLabels,key)&&
    (preview||settings.soundMode==='full'||important.has(key));

  function stopVoice(fade=.012){
    if(!active)return;
    const {source,gain}=active;
    active=null;
    try{
      const t=context.currentTime;
      gain.gain.cancelScheduledValues(t);
      gain.gain.setValueAtTime(gain.gain.value,t);
      gain.gain.linearRampToValueAtTime(0,t+fade);
      source.stop(t+fade+.002);
    }catch{/* Already released by the audio device. */}
  }
  function release(){
    if(active||disposed)return;
    request++;bank=null;decoded.clear();
    if(context&&context.state!=='closed')context.close().catch(()=>{});
    context=null;master=null;
  }
  function rest(){
    clearTimeout(idle);clearTimeout(retire);
    if(disposed||active)return;
    const hidden=globalThis.document?.hidden||globalThis.document?.documentElement?.dataset?.nativeHidden==='true';
    if(context||bank)retire=setTimeout(release,hidden||!enabled()?12000:60000);
    if(!context)return;
    idle=setTimeout(()=>{
      if(!active&&context?.state==='running')context.suspend().catch(()=>{});
    },enabled()?5000:45);
  }
  function configure(prefs){
    const before=settings;
    settings={sounds:prefs.sounds===true,
      soundPack:['wood','crystal'].includes(prefs.soundPack)?prefs.soundPack:'classic',
      soundMode:prefs.soundMode==='essential'?'essential':'full',
      soundVolume:Number.isInteger(prefs.soundVolume)?Math.max(0,Math.min(100,prefs.soundVolume)):soundDefaults.soundVolume};
    if(before.soundPack!==settings.soundPack){
      request++;last=null;stopVoice();bank=null;decoded.clear();rest();
    } else if(!enabled()||before.soundMode!==settings.soundMode){
      request++;last=null;
      if(!enabled()||active&&!accepts(active.key,active.preview))stopVoice();
      rest();
    }
    if(master&&before.soundVolume!==settings.soundVolume)
      master.gain.setTargetAtTime(settings.soundVolume/100,context.currentTime,.008);
  }
  function loadBank(){
    if(!bank){
      const source=Promise.resolve(api.tones(settings.soundPack)).catch(()=>{
        if(bank===source)bank=null;
        return {};
      });
      bank=source;
    }
    return bank;
  }
  // The meter also works when muted, without opening a device. The packaged
  // samples are canonical PCM16 mono WAVs with a 44-byte RIFF header.
  async function waveform(key,columns=68){
    try{
      if(!api?.tones||disposed||!Object.hasOwn(soundLabels,key))return null;
      const source=loadBank();
      const bytes=(await source)[key];
      if(disposed||bank!==source)return null;
      if(!active&&!context)rest();
      if(!bytes||bytes.length<46)return null;
      const file=new DataView(new Uint8Array(bytes).buffer);
      const rate=file.getUint32(24,true),n=(file.byteLength-44)/2;
      if(file.getUint32(0)!==0x52494646||rate!==24000||file.getUint16(34,true)!==16||
          file.getUint16(22,true)!==1||file.getUint32(40,true)!==n*2)return null;
      const peaks=Array(columns).fill(0);
      for(let i=0;i<n;i++){
        const j=Math.floor(i*columns/n);
        peaks[j]=Math.max(peaks[j],Math.abs(file.getInt16(44+i*2,true)));
      }
      const max=Math.max(...peaks,1);
      return {ms:Math.round(1000*n/rate),values:peaks.map(p=>Math.sqrt(p/max))};
    }catch{return null;}
  }
  function init(){
    if(!globalThis.AudioContext||!api?.tones)return false;
    if(!context||context.state==='closed'){
      context=new AudioContext({latencyHint:'interactive'});
      master=context.createGain();
      master.gain.value=settings.soundVolume/100;
      master.connect(context.destination);
      decoded.clear();
    }
    loadBank();
    return true;
  }
  async function buffer(key){
    const source=bank,device=context;
    const tracks=await source;
    if(!tracks?.[key]||disposed||bank!==source||context!==device)return;
    if(!decoded.has(key)){
      // decodeAudioData takes ownership of its input. Retain the original bytes
      // to allow a new context after an output device has been disconnected.
      const bytes=new Uint8Array(tracks[key]);
      decoded.set(key,context.decodeAudioData(bytes.buffer).catch(()=>null));
    }
    return decoded.get(key);
  }
  function warm(){
    if(disposed||!enabled())return;
    try{if(init()){void buffer('open').catch(()=>{});rest();}}catch{}
  }
  async function play(key,{preview=false,onStart}={}){
    if(!accepts(key,preview))return false;
    const now=performance.now(),rank=priority(key);
    // Logical events, not pointer repeats. A flag requiring attention wins
    // over the page change or dialog opening that may happen in the same frame.
    if(!preview&&last){
      const age=now-last.time;
      // A completed operation can arrive before its short starting cue decodes.
      // Let completion replace that cue. Never replay the same completion in a burst.
      const completed=(last.key==='scan'&&key==='ready')||
        (['confirm','review'].includes(last.key)&&key==='finish');
      if(!completed&&((key===last.key&&age<(rank>=3?850:rank===2?240:85))||
          (rank<last.rank&&age<(last.rank>=3?440:200))||
          (rank===last.rank&&age<(rank>=3?300:rank===2?64:78))))return false;
    }
    const ticket=++request;
    last={key,time:now,rank,preview};
    clearTimeout(idle);clearTimeout(retire);
    try{
      if(!init())return false;
      const resume=context.state==='running'?null:context.resume();
      const [clip]=await Promise.all([buffer(key),resume]);
      if(!clip||ticket!==request||!accepts(key,preview)||context.state!=='running'||
          performance.now()-now>(preview?1600:rank>=3?700:280))return false;
      stopVoice();
      const source=context.createBufferSource(),gain=context.createGain();
      source.buffer=clip;
      source.connect(gain);gain.connect(master);
      source.onended=()=>{
        source.disconnect();gain.disconnect();
        if(active?.source===source){active=null;rest();}
      };
      source.start();
      active={source,gain,key,preview};
      onStart?.(clip);
      return true;
    }catch{return false;}
    finally{
      if(ticket===request&&!active){last=null;rest();}
    }
  }
  function stopPreview(){
    if(!last?.preview&&!active?.preview)return;
    if(last?.preview){request++;last=null;}
    if(active?.preview)stopVoice();
    rest();
  }
  function destroy(){
    disposed=true;request++;clearTimeout(idle);clearTimeout(retire);stopVoice(0);
    decoded.clear();bank=null;
    if(context&&context.state!=='closed')context.close().catch(()=>{});
  }
  function visibility(){
    if(disposed)return;
    if(globalThis.document?.hidden||globalThis.document?.documentElement?.dataset?.nativeHidden==='true'){
      stopPreview();
      if(!active)rest();
    }
  }
  return {configure,warm,play,waveform,stopPreview,destroy,visibility};
}

export const sounds=interfaceSounds(globalThis.yingxuHost?.transfers);
globalThis.document?.addEventListener('visibilitychange',sounds.visibility);
globalThis.document?.addEventListener('yingxu:visibilitychange',sounds.visibility);
