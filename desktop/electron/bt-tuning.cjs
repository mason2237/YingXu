'use strict';
// Ranking is optional. Untrusted responses can only select literal strings
// already in the engine's catalog. No account, hash, or link goes to GitHub.
const fs=require('node:fs/promises');
const day=86400_000;
const base='https://raw.githubusercontent.com/ngosang/trackerslist/master/';
async function readRanking(file,signal){
  const res=await fetch(base+file,{redirect:'error',credentials:'omit',signal});
  if(!res.ok||!res.body)throw Error('列表暂不可用');
  let size=0,parts=[];
  for await(const bytes of res.body){
    size+=bytes.length;
    if(size>65536)throw Error('列表过大');
    parts.push(bytes);
  }
  return Buffer.concat(parts).toString('utf8').split(/\s+/);
}
function choose(catalog,ranking){
  const allowed=new Set(catalog);
  const ranked=[...new Set(ranking.filter(url=>allowed.has(url)))];
  const take=(scheme,limit)=>{
    const live=ranked.filter(s=>s.startsWith(scheme));
    return (live.length?live:catalog.filter(s=>s.startsWith(scheme))).slice(0,limit);
  };
  return [...take('udp:',6),...take('https:',2)];
}
class BTTuning {
  constructor(engine,cache,notify,read=readRanking){
    this.engine=engine;this.cache=cache;this.notify=notify;this.read=read;
    this.sequence=0;this.reset();
  }
  reset(){
    this.sequence++;this.abort?.abort();clearTimeout(this.timer);
    this.state={public:false,shareKiB:0,count:0,status:'off',updated:0};
  }
  async set(params){
    const {shareKiB,confirmed}=params;
    if(confirmed!==true||typeof params.public!=='boolean'||![0,32,64,128,256].includes(shareKiB))
      throw Error('请选择有效的 BT 选项。');
    const seq=++this.sequence;
    this.abort?.abort();clearTimeout(this.timer);
    const catalog=params.public?await this.engine.call('btCatalog'):[];
    if(this.sequence!==seq)throw Error('下载设置已变化，请重试。');
    let updated=0,ranking=[],status='off';
    if(params.public){
      try{
        const data=JSON.parse(await fs.readFile(this.cache,'utf8'));
        if(Array.isArray(data.ranking)&&Number.isSafeInteger(data.updated)&&data.updated<=Date.now()&&data.updated>0){
          ranking=data.ranking.filter(addr=>catalog.includes(addr));updated=ranking.length?data.updated:0;
        }
      }catch{}
      status=updated?'cached':'builtin';
    }
    const apply=async()=>{
      if(this.sequence!==seq)return;
      const extra=choose(catalog,ranking);
      await this.engine.call('btTuning',{extra,shareKiB});
      if(this.sequence!==seq)return;
      this.state={public:params.public,shareKiB,count:extra.length,status,updated};
      this.notify('tuning');
    };
    await apply();
    if(this.sequence!==seq)throw Error('下载设置已变化，请重试。');
    if(params.public){
      const update=async()=>{
        if(seq!==this.sequence)return;
        this.abort=new AbortController();
        const signal=AbortSignal.any([this.abort.signal,AbortSignal.timeout(5000)]);
        try{
          const results=await Promise.allSettled(['trackers_best.txt','trackers_all_https.txt'].map(name=>this.read(name,signal)));
          if(seq!==this.sequence)return;
          const list=results.flatMap(r=>r.status==='fulfilled'?r.value:[]);
          const matches=[...new Set(list.filter(addr=>catalog.includes(addr)))];
          if(matches.length<2)throw Error('未找到可用的受信地址');
          ranking=matches;updated=Date.now();status='updated';
          await apply();
          if(seq===this.sequence)await fs.writeFile(this.cache,JSON.stringify({ranking,updated}),{mode:0o600}).catch(()=>{});
        }catch{
          if(seq===this.sequence){
            this.state.status=this.state.updated?'stale':'fallback';
            this.notify('tuning');
          }
        }
        if(seq===this.sequence)this.timer=setTimeout(update,day).unref();
      };
      const wait=Math.max(0,updated+day-Date.now());
      if(wait)this.timer=setTimeout(update,wait).unref();
      else {this.state.status='checking';void update();}
    }
    return this.state;
  }
}
module.exports={BTTuning,choose,readRanking};
