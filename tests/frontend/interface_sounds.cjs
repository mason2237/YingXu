// Exercise the production mixer deterministically without using an audio device.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const frontend=path.join(__dirname,'../../frontend');
const source=fs.readFileSync(path.join(frontend,'js/components/interface-sounds.js'),'utf8').replace(/^export /gm,'');
let now=100,accesses=0,decodes=0,contexts=0;
const starts=[],stops=[],clock=new Map();
function advance(ms){
  now+=ms;
  for(const [token,at] of clock)if(now>=at){clock.delete(token);token();}
}
class Gain {
  constructor(){
    this.gain={value:1,cancelScheduledValues(){},linearRampToValueAtTime(v){this.value=v;},
      setValueAtTime(v){this.value=v;},setTargetAtTime(v){this.value=v;}};
  }
  connect(to){this.to=to;}
  disconnect(){}
}
class Device {
  constructor(){this.state='running';this.destination={};contexts++;Device.last=this;}
  get currentTime(){return now/1000;}
  createGain(){return new Gain();}
  createBufferSource(){return {
    connect(to){this.to=to;},disconnect(){},start(){starts.push(this);},stop(t){stops.push(t);this.onended();},
  };}
  async decodeAudioData(data){decodes++;return {duration:(data.byteLength-44)/48000};}
  async resume(){this.state='running';}
  async suspend(){this.state='suspended';}
  async close(){this.state='closed';}
}
const mixer=vm.runInNewContext(source+'\n;({interfaceSounds,soundDefaults,soundLabels,soundGroups})',{
  AudioContext:Device,performance:{now:()=>now},setTimeout(fn,ms){clock.set(fn,now+ms);return fn;},
  clearTimeout:token=>clock.delete(token)
});
const keys=Object.keys(mixer.soundLabels),bank={};
assert.deepEqual(keys,[...mixer.soundGroups.flatMap(group=>group[1])]);
assert.equal(new Set(keys).size,20);
for(const key of keys)bank[key]=new Uint8Array(fs.readFileSync(path.join(frontend,'assets/sounds',key+'.wav')));
const load=async()=>{accesses++;return bank;};
(async()=>{
  const audio=mixer.interfaceSounds({tones:load});
  const defaults=mixer.soundDefaults;
  audio.warm();
  assert.equal(await audio.play('finish'),false);
  for(const key of keys){
    const {ms,values}=await audio.waveform(key);
    assert.ok(ms>=40&&ms<650);
    assert.equal(values.length,68);assert.equal(Math.max(...values),1);
  }
  assert.equal(accesses,1);
  assert.equal(contexts,0,'waveform and muted use do not open an audio device');
  audio.configure(defaults);
  assert.equal(await audio.play('constructor'),false);
  assert.equal(await audio.play('scan'),true);
  assert.equal(starts[0].to.to.gain.value,.5);
  assert.equal(await audio.play('ready'),true);
  assert.equal(await audio.play('ready'),false);
  assert.equal(await audio.play('select'),false);
  assert.equal(await audio.play('confirm'),true);
  assert.equal(await audio.play('finish'),true);
  assert.equal(await audio.play('error'),true);
  assert.equal(await audio.play('open'),false);
  assert.equal(await audio.play('finish'),false);
  assert.equal(stops.length,starts.length-1,'superseded voices are released');
  advance(1200);
  audio.configure({...defaults,soundMode:'essential',soundVolume:31});
  assert.equal(await audio.play('pause'),false);
  assert.equal(await audio.play('review'),true);
  assert.equal(starts.at(-1).to.to.gain.value,.31);
  for(const key of keys)assert.equal(await audio.play(key,{preview:true}),true);
  assert.equal(decodes,20);
  assert.equal(contexts,1);
  audio.stopPreview();
  assert.equal(stops.length,starts.length);
  advance(6000);
  assert.equal(Device.last.state,'suspended');
  assert.equal(await audio.play('error'),true);
  assert.equal(Device.last.state,'running');
  audio.configure({...defaults,soundVolume:0});
  assert.equal(await audio.play('finish',{preview:true}),false);
  advance(100);
  assert.equal(Device.last.state,'suspended');
  audio.destroy();
  assert.equal(Device.last.state,'closed');
  assert.equal(await audio.play('error'),false);

  let complete;
  const late=mixer.interfaceSounds({tones:()=>new Promise(resolve=>{complete=resolve;})});
  late.configure(defaults);
  const count=starts.length;
  const preview=late.play('open',{preview:true});
  late.stopPreview();complete(bank);
  assert.equal(await preview,false);
  const pending=late.play('finish');
  late.configure({...defaults,sounds:false});
  assert.equal(await pending,false);
  assert.equal(starts.length,count);
  late.destroy();

  const missing=mixer.interfaceSounds({tones:async()=>({save:bank.save})});
  missing.configure(defaults);
  assert.equal(await missing.play('error'),false);
  assert.equal(await missing.play('save'),true);
  missing.destroy();
  const packed=(pack,key)=>new Uint8Array(fs.readFileSync(path.join(frontend,'assets/sounds',pack,key+'.wav')));
  const tones=Object.fromEntries(['wood','crystal'].map(pack=>[pack,Object.fromEntries(keys.map(key=>[key,packed(pack,key)]))]));
  let deliver,seen=[];
  const switched=mixer.interfaceSounds({tones:async pack=>{
    seen.push(pack);
    return pack==='classic'?new Promise(resolve=>{deliver=resolve;}):tones[pack];
  }});
  switched.configure(defaults);
  const old=switched.play('select',{preview:true});
  switched.configure({...defaults,soundPack:'wood'});
  assert.equal(await switched.play('select',{preview:true}),true);
  deliver(bank);
  assert.equal(await old,false);
  for(const pack of ['wood','crystal']){
    switched.configure({...defaults,soundPack:pack});
    for(const key of keys){
      const sample=await switched.waveform(key);
      assert.equal(sample.ms,(tones[pack][key].length-44)/48);
      assert.equal(await switched.play(key,{preview:true}),true);
      assert.equal(Math.round(starts.at(-1).buffer.duration*1000),sample.ms);
    }
  }
  assert.deepEqual(seen,['classic','wood','crystal']);
  switched.stopPreview();
  advance(62000);
  assert.equal(Device.last.state,'closed');
  assert.equal(await switched.play('finish'),true);
  assert.equal(seen.length,4);
  switched.destroy();
  assert.equal(clock.size,0);
  console.log('PASS: 60 PCM meters, pack switching, idle memory release, shared decoding, prompt priority, preview, mute, idle, late responses, unavailable sounds.');
})().catch(error=>{console.error(error);process.exitCode=1;});
