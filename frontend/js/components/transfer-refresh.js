// "progress" carries counters only. The host tracks task state and pairing
// independently, so background windows never need to fetch lists for it.
export function transferRefresh({refresh,visible,hidden,schedule=setTimeout,clear=clearTimeout}) {
  let pending=null,priority=0,dirty=false,working=false,disposed=false;
  function flush() {
    pending=null;
    if(disposed||working||!priority)return;
    if(priority===1&&!visible()){dirty=true;priority=0;return;}
    priority=0;
    working=true;
    Promise.resolve().then(refresh).finally(()=>{
      working=false;
      if(!disposed&&priority)queue(priority);
    });
  }
  function queue(level) {
    if(disposed)return;
    if(level===1&&!visible()){dirty=true;return;}
    if(pending!==null&&level<=priority)return;
    priority=Math.max(priority,level);
    if(working)return;
    if(pending!==null)clear(pending);
    pending=schedule(flush,priority===1?350:priority===2?90:16);
  }
  function event(type) {
    if(type==='progress')queue(1);
    else queue(type==='tasks'?2:3);
  }
  function visibility(){
    if(hidden()){
      dirty=true;
      if(priority===1){if(pending!==null)clear(pending);pending=null;priority=0;}
    } else if(dirty) {
      dirty=false;queue(3);
    }
  }
  function dispose(){disposed=true;if(pending!==null)clear(pending);pending=null;priority=0;}
  return {event,visibility,dispose};
}
