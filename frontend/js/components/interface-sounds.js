// Original PCM chimes, mixed at a low level. No player, media session or device changes.
export function interfaceSounds(api){
  let enabled=false,context=null,buffers=null,current=null,token=0;
  function prepare(){
    if(!enabled||!globalThis.AudioContext||!api?.tones)return;
    try{
      context??=new AudioContext({latencyHint:'interactive'});
      if(context.state==='suspended')context.resume().catch(()=>{});
      buffers??=api.tones().then(async tracks=>Object.fromEntries(await Promise.all(
        Object.entries(tracks).map(async([key,wave])=>[key,await context.decodeAudioData(new Uint8Array(wave).buffer)])
      ))).catch(()=>{buffers=null;return {}});
    }catch{/* Audio unavailability never interrupts a download. */}
  }
  // On restart some platforms defer playback until the first real gesture.
  document.addEventListener('pointerdown',prepare,{capture:true,passive:true});
  document.addEventListener('keydown',prepare,true);
  function set(on){
    if(on===enabled)return;
    enabled=on;token++;
    if(enabled){prepare();return;}
    try{current?.stop();current=null;context?.suspend().catch(()=>{});}catch{}
  }
  async function play(key){
    if(!enabled)return;
    prepare();
    const before=performance.now(),seq=++token;
    try{
      const clip=(await buffers)?.[key];
      if(!enabled||seq!==token||!clip||context.state!=='running'||performance.now()-before>500)return;
      const source=context.createBufferSource(),gain=context.createGain();
      source.buffer=clip;gain.gain.value=.32;
      source.connect(gain);gain.connect(context.destination);
      source.onended=()=>{source.disconnect();gain.disconnect();if(current===source)current=null;};
      current?.stop();current=source;source.start();
    }catch{/* A cue is always optional. */}
  }
  return {set,play};
}
