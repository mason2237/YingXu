import {windowInactive} from '../visibility.js';

// One short burst follows a completed scan or transfer. Keep the backing store
// local to the icon, including on a high DPI / ultrawide desktop.
const side=178,mid=side/2,turn=2*Math.PI;
const particles=Array.from({length:21},(_,i)=>{
  const angle=i*2.39996;
  const reach=38+(i*17%39);
  return {x:Math.cos(angle)*reach,y:Math.sin(angle)*reach*.78,lifetime:.77+(i%5)*.055,
    size:i%5===0?5.3:1.35+(i%3)*.45,star:i%5===0,color:i%4};
});
export class ParticleFeedback {
  constructor(canvas,reduced) {
    this.canvas=canvas;this.reduced=reduced;
    this.context=canvas.getContext('2d');this.raf=0;this.frames=0;this.enabled=true;
  }
  stop() {
    cancelAnimationFrame(this.raf);this.raf=0;
    this.context?.clearRect(0,0,this.canvas.width,this.canvas.height);
    this.canvas.hidden=true;
  }
  burst(element) {
    this.stop();
    if(!this.enabled||this.reduced()||windowInactive()||!this.context||!element?.isConnected)return;
    const box=element.getBoundingClientRect();
    if(!box.width||!box.height)return;
    const canvas=this.canvas,dpr=Math.min(devicePixelRatio||1,2);
    canvas.width=canvas.height=Math.round(side*dpr);
    Object.assign(canvas.style,{inset:'auto',width:side+'px',height:side+'px',
      left:(box.left+box.width/2-mid)+'px',top:(box.top+box.height/2-mid)+'px'});
    canvas.hidden=false;
    const ctx=this.context,start=performance.now();
    const colors=document.documentElement.dataset.theme==='dark'?
      ['#9ee4ff','#6af3cd','#9ab6ff','#f4ce94']:['#366dfa','#25a7b0','#7d75f1','#edac38'];
    ctx.setTransform(dpr,0,0,dpr,0,0);
    const frame=now=>{
      const t=Math.max(0,(now-start)/790);
      if(t>=1||windowInactive()||this.reduced()||!this.enabled||!element.isConnected){this.stop();return;}
      ctx.clearRect(0,0,side,side);
      const wave=Math.min(1,t*1.65);
      ctx.globalAlpha=.44*(1-wave);ctx.lineWidth=2-wave;ctx.strokeStyle=colors[0];
      ctx.beginPath();ctx.arc(mid,mid,16+34*(1-(1-wave)**3),0,turn);ctx.stroke();
      for(const p of particles){
        const life=t/p.lifetime;
        if(life>=1)continue;
        const travel=.23+.77*(1-(1-life)**3);
        const x=mid+p.x*travel,y=mid+p.y*travel-15*life+20*life*life;
        const size=p.size*(1-life*.55);
        ctx.globalAlpha=Math.min(1,life*8)*(1-life**2);
        ctx.fillStyle=colors[p.color];ctx.beginPath();
        if(p.star){
          for(let i=0;i<8;i++){
            const a=i*turn/8+life*1.35,r=i%2?size*.3:size;
            ctx.lineTo(x+Math.cos(a)*r,y+Math.sin(a)*r);
          }
        }else ctx.arc(x,y,size,0,turn);
        ctx.fill();
      }
      ctx.globalAlpha=1;this.frames++;this.raf=requestAnimationFrame(frame);
    };
    this.raf=requestAnimationFrame(frame);
  }
}
