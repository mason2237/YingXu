import {windowInactive,onWindowVisibility} from '../visibility.js';
import {animateOnce} from './interaction.js';

const $=id=>document.getElementById(id);
const tau=Math.PI*2;
const clamp=x=>Math.max(-1,Math.min(1,x));

// Draw inside the dialog. A body canvas is behind the native modal backdrop.
// Every impulse has a finite duration and the scene stays static at rest.
export class AppearancePreview {
  constructor(appearance,effects){
    this.appearance=appearance;this.effects=effects;
    this.dialog=$('appearance-dialog');this.scene=$('look-scene');
    this.cue=this.scene.querySelector('.look-cue');
    this.back=$('look-wave');this.front=$('look-burst');
    this.ctx=this.back.getContext('2d');this.spark=this.front.getContext('2d');
    this.x=0;this.y=0;this.tx=0;this.ty=0;this.start=-Infinity;this.frame=0;
    this.themes=[...$('look-themes').querySelectorAll('button')];
    for(const b of this.themes)b.addEventListener('click',async()=>{
      if(b.dataset.mode!==appearance.state.theme)await appearance.update({theme:b.dataset.mode},b);
      this.sync();
    });
    this.scene.addEventListener('pointermove',event=>{
      if(effects.reduced)return;
      const box=this.scene.getBoundingClientRect();
      this.tx=clamp(2*(event.clientX-box.left)/box.width-1);
      this.ty=clamp(2*(event.clientY-box.top)/box.height-1);
      this.wake();
    },{passive:true});
    this.scene.addEventListener('pointerleave',()=>{this.tx=this.ty=0;this.wake();});
    $('particle-preview').addEventListener('click',()=>this.play());
    this.dialog.addEventListener('close',()=>this.stop());
    this.dialog.addEventListener('toggle',()=>this.sync());
    this.observer=new ResizeObserver(()=>this.sync());
    this.observer.observe(this.scene);
    appearance.addEventListener('connected',()=>this.sync());
    onWindowVisibility(()=>{if(windowInactive())this.stop();else this.sync();});
    window.addEventListener('pagehide',()=>{this.stop();this.observer.disconnect();},{once:true});
  }
  stop(){
    cancelAnimationFrame(this.frame);this.frame=0;this.start=-Infinity;
    this.x=this.y=this.tx=this.ty=0;
    this.cue.style.transform='none';
    this.spark?.clearRect(0,0,this.front.width,this.front.height);
  }
  sync(){
    const state=this.appearance.state;
    for(const b of this.themes){
      b.disabled=!this.appearance.connected;
      b.setAttribute('aria-pressed',String(b.dataset.mode===state.theme));
    }
    this.scene.dataset.glass=state.glassEnabled?state.strength:'off';
    this.scene.dataset.glow=state.lighting;
    if(!this.dialog.open||!this.ctx||!this.spark)return;
    const w=this.scene.clientWidth,h=this.scene.clientHeight;
    if(!w||!h)return;
    const dpr=Math.min(devicePixelRatio||1,2);
    for(const canvas of [this.back,this.front]){
      if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){
        canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);
      }
    }
    this.w=w;this.h=h;
    for(const ctx of [this.ctx,this.spark])ctx.setTransform(dpr,0,0,dpr,0,0);
    if(this.effects.reduced||windowInactive())this.stop();
    this.draw(performance.now());
  }
  play(){
    if(this.effects.reduced||!this.dialog.open)return;
    this.start=performance.now();this.wake();
    animateOnce(this.cue,[{scale:'1'},{scale:'.955',offset:.16},{scale:'1.045',offset:.48},{scale:'1'}],{duration:660});
  }
  wake(){
    if(this.frame||!this.dialog.open||this.effects.reduced||windowInactive()||!this.w)return;
    this.frame=requestAnimationFrame(now=>{
      this.frame=0;
      if(!this.dialog.open||windowInactive()||this.effects.reduced){this.stop();return;}
      this.x+=(this.tx-this.x)*.18;this.y+=(this.ty-this.y)*.18;
      this.draw(now);
      if(now-this.start<1140||Math.abs(this.tx-this.x)+Math.abs(this.ty-this.y)>.003)this.wake();
    });
  }
  draw(now){
    const {w,h,x,y,ctx,spark}=this;
    const t=Math.min(1,Math.max(0,(now-this.start)/1120));
    const pulse=Math.sin(t*Math.PI)**2;
    const dark=this.appearance.state.resolvedTheme==='dark';
    const light={off:0,soft:.46,enhanced:1}[this.appearance.state.lighting]??1;
    const hue=dark?['#101839','#34378f','#4654cf']:['#3555de','#7099ff','#b4caff'];
    const fill=ctx.createLinearGradient(0,0,w*.53,h);
    hue.forEach((c,i)=>fill.addColorStop(i/2,c));
    ctx.fillStyle=fill;ctx.fillRect(0,0,w,h);
    function halo(px,py,r,color,alpha){
      if(!alpha)return;
      const glow=ctx.createRadialGradient(px,py,0,px,py,r);
      glow.addColorStop(0,color);glow.addColorStop(1,color+'00');
      ctx.globalAlpha=alpha;ctx.fillStyle=glow;ctx.fillRect(0,0,w,h);ctx.globalAlpha=1;
    }
    halo(w*(.78+x*.16),h*(.14+y*.13),w*.63,'#46f3ff',light*.77);
    halo(w*(.17-x*.12),h*(.62+y*.1),w*.61,'#ffb1ed',light*.77);
    halo(w*.5,h*.4,w*.53,'#ffffff',pulse*.4);
    if(this.effects.mistEnabled){
      for(let line=0;line<43;line++){
        const v=line/42;
        ctx.beginPath();
        for(let i=0;i<=48;i++){
          const u=i/48;
          const z=(.395+v*.37+.13*Math.sin(tau*(u*.86+v*.19+x*.07)+pulse*1.4)+.056*Math.cos(tau*(u*1.1-v*.5+y*.09)))*h;
          if(!i)ctx.moveTo(0,z);else ctx.lineTo(u*w,z);
        }
        ctx.strokeStyle=line%7?'#f1fdff37':'#ffffff99';ctx.lineWidth=line%7?.8:1.25;ctx.stroke();
      }
    }
    this.cue.style.transform='perspective(580px) translate('+x*6+'px,'+y*5+'px) rotateX('+(-y*10)+'deg) rotateY('+(x*10)+'deg)';
    spark.clearRect(0,0,w,h);
    if(t>=1||!this.effects.particlesEnabled)return;
    spark.save();
    for(let i=0;i<34;i++){
      const life=Math.min(1,t*(1+(i%5)*.08));
      const angle=i*2.39996;
      const d=(.2+.38*(1-(1-life)**3))*(.79+Math.sin(i*13)*.17);
      const px=w*(.5+Math.cos(angle)*d)+x*6,py=h*(.4+.76*Math.sin(angle)*d+.14*life**2)+y*5;
      const r=i%4?1.6:4;
      spark.globalAlpha=Math.sin(life*Math.PI)**.65;
      spark.fillStyle=['#fff','#d6faff','#ffe6ba'][i%3];spark.beginPath();
      if(i%4)spark.arc(px,py,r,0,tau);
      else for(let j=0;j<8;j++){
        const a=tau*j/8+t*2,rad=j%2?r*.34:r*1.6;
        spark.lineTo(px+Math.cos(a)*rad,py+Math.sin(a)*rad);
      }
      spark.fill();
    }
    spark.restore();
  }
}
