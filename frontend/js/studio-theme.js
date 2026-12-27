export const studioDefaults=Object.freeze({accent:'#4169ed',frost:52,glow:60,effectsMode:'auto'});
export const swatches=[
  ['#4169ed','映序蓝'],['#008b81','潮汐'],['#8854da','紫藤'],['#ce526f','蔷薇'],['#c4771c','琥珀'],
];
export const isAccent=value=>typeof value==='string'&&/^#[a-fA-F0-9]{6}$/.test(value);
const rgb=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
const toHex=channels=>'#'+channels.map(c=>Math.round(c).toString(16).padStart(2,'0')).join('');
function luminance(hex){
  const [r,g,b]=rgb(hex).map(c=>c/255<=.04045?c/3294.6:((c/255+.055)/1.055)**2.4);
  return r*.2126+g*.7152+b*.0722;
}
export function mix(a,b,amount) {
  const end=rgb(b);
  return toHex(rgb(a).map((n,i)=>n*(1-amount)+end[i]*amount));
}
// Keep white labels legible even for very pale custom colors. A near-black
// accent gets a lighter variant on dark surfaces while retaining the hue.
export function palette(input,dark=false) {
  const color=isAccent(input)?input.toLowerCase():studioDefaults.accent;
  let primary=color,ink=color;
  for(let n=1;n<=80&&luminance(primary)>.155;n++)primary=mix(color,'#000000',n/80);
  for(let n=1;n<=80&&(dark?luminance(ink)<.49:luminance(ink)>.124);n++)
    ink=mix(color,dark?'#ffffff':'#000000',n/80);
  return {color,primary,ink,end:mix(primary,'#080e23',.16),
    soft:mix(color,'#ffffff',.44),deep:mix(primary,'#07112b',.63)};
}
const percent=(n,def)=>Number.isInteger(n)&&n>=0&&n<=100?n:def;
export function applyStudioTheme(state) {
  const root=document.documentElement;
  const dark=state.resolvedTheme==='dark';
  const tones=palette(state.accent,dark);
  const frost=state.glassEnabled?percent(state.frost,studioDefaults.frost):0;
  const glow=state.lighting==='off'?0:percent(state.glow,studioDefaults.glow)*(state.lighting==='soft'?.55:1);
  root.dataset.studioAccent=tones.color===studioDefaults.accent?'default':'custom';
  root.dataset.glassSurface=state.glassEnabled?'on':'off';
  root.dataset.studioLight=glow?'on':'off';
  const vars={
    '--yx-primary':tones.primary,'--yx-deep':tones.deep,'--yx-soft':tones.soft,
    '--yx-ink':tones.ink,'--yx-accent':tones.color,'--yx-end':tones.end,
    '--yx-blur':(frost*.24).toFixed(1)+'px','--yx-opacity':(100-frost*.22).toFixed(1)+'%',
    '--yx-tint':(glow*.21).toFixed(1)+'%','--yx-halo':(glow*.36).toFixed(1)+'%',
    '--yx-glass':(frost*.46).toFixed(1)+'%',
  };
  for(const [key,value] of Object.entries(vars))
    if(root.style.getPropertyValue(key)!==value)root.style.setProperty(key,value);
}
