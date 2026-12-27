// Exercise the real online renderer with a local IPC and DOM double.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const code=fs.readFileSync(path.join(__dirname,'../../frontend/js/online.js'),'utf8').replace(/^import[^\n]*\n/gm,'');
const noop=()=>{};
class Element {
  constructor(text=''){
    Object.assign(this,{textContent:text,style:{},value:'',parentElement:{},dataset:{},attributes:{},handlers:{}});
  }
  get options(){return [{value:'zimuku'},{value:'subhd'}];}
  addEventListener(name,handler){this.handlers[name]=handler;}
  hasAttribute(name){return Object.hasOwn(this.attributes,name);}
  setAttribute(name,value){this.attributes[name]=value;}
  removeAttribute(name){delete this.attributes[name];}
  querySelectorAll(){return [];}
  replaceChildren(...nodes){this.textContent=nodes.map(node=>node.textContent||'').join('');}
  append(){}
}
const elements={},get=id=>elements[id]??=new Element();
const task={taskId:'one',phase:'searching',query:'Movie',provider:'zimuku',videoName:'Movie.mkv'};
let verify,refresh;
const searches=[],cues=[];
const api={
  onChange:fn=>{refresh=fn;},onVerification:fn=>{verify=fn;},onNotice:noop,onAppearance:noop,appearance:async()=>({}),
  async request(action,params){
    if(action==='online.query')return {tasks:[{...task}],total:1,language:'bilingual'};
    if(action==='online.candidates'||action==='online.downloads')return {rows:[],total:0};
    if(action==='online.start'){
      searches.push(params);task.phase='searching';return {taskId:task.taskId};
    }
    throw Error(action);
  }
};
(async()=>{
  await vm.runInNewContext('(async()=>{'+code+'\n})()',{
    document:{getElementById:get,documentElement:new Element(),createTextNode:text=>new Element(text),
      createDocumentFragment:()=>new Element(),querySelector:()=>new Element()},
    window:{addEventListener:noop},matchMedia:()=>({addEventListener:noop}),yingxuOnline:api,
    cue:key=>cues.push(key),icons:noop,iconNode:()=>new Element(),mountInteractions:noop,reveal:noop,revealRows:noop,
    perform:(_button,work)=>work(),el:(_tag,_style,text)=>new Element(text),SubtitleQuality:class{sync(){}}
  });
  const button=get('search'),highlighted=()=>button.hasAttribute('data-continue');
  const signal=(state,epoch=1,taskId='one')=>verify({taskId,state,epoch});
  assert.equal(button.disabled,true);
  signal('waiting');task.phase='awaiting_user';task.reason='请完成网站验证';await refresh();
  assert.equal(highlighted(),false);
  signal('ready',1,'other');signal('ready',0);
  assert.equal(highlighted(),false);
  signal('ready');await refresh();
  assert.equal(highlighted(),true);assert.equal(button.disabled,false);assert.equal(button.textContent,'查找字幕');
  assert.match(get('notice').textContent,/再点一次「查找字幕」/);
  assert.equal(searches.length,0);
  assert.deepEqual(cues,['review']);
  await button.onclick();
  assert.equal(searches.length,1);assert.equal(searches[0].query,'Movie');
  assert.deepEqual(cues,['review','scan']);
  assert.equal(highlighted(),false);assert.equal(button.disabled,true);
  task.phase='awaiting_user';await refresh();signal('waiting',2);
  get('query').value='New movie';get('query').handlers.input();signal('ready',2);
  assert.equal(highlighted(),false);assert.equal(searches.length,1);
  task.phase='candidates_ready';await refresh();await refresh();
  assert.equal(cues.filter(x=>x==='ready').length,1);
  console.log('Manual resume button, refresh, stale prompts and click count passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});
