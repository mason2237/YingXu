import {BridgeClient} from './bridge-client.js';

export class LocalAdapter extends EventTarget {
  constructor() {
    super();this.mode = 'local';this.client = new BridgeClient();this.waiters = new Map();this.poll = 0;this.closed = false;
    this.client.addEventListener('state',event => {
      const message = event.detail;this.receive(message.payload.state);
      if (message.type === 'folder.changed' && message.payload.dropped) this.dispatchEvent(new Event('folderdrop'));
      if (message.type === 'app.error') this.dispatchEvent(new CustomEvent('error',{detail:message.payload.message}));
    });
    this.client.addEventListener('disconnect',event => {
      this.closed = true;clearTimeout(this.poll);
      for (const group of this.waiters.values()) for (const waiter of group) waiter.reject(new Error(event.detail));
      this.waiters.clear();this.dispatchEvent(new CustomEvent('disconnect',{detail:event.detail}));this.dispatchEvent(new CustomEvent('error',{detail:event.detail}));
    });
    window.addEventListener('pagehide',() => {
      this.closed = true;clearTimeout(this.poll);this.client.dispose();
      for (const group of this.waiters.values()) for (const waiter of group) {const error = new Error('页面已关闭');error.code = 'CLOSING';waiter.reject(error);}
      this.waiters.clear();
    },{once:true});
  }
  async init() {if (!this.ready) this.ready = this.client.connect().then(state => {this.receive(state);return state;});return this.ready;}
  receive(state) {
    if (!state || this.closed) return;
    this.state = state;
    if (state.job?.status === 'running') this.dispatchEvent(new CustomEvent('loading',{detail:state.job}));
    this.dispatchEvent(new CustomEvent('backend',{detail:state}));
    const job = state.job;
    if (job && !state.busy && job.status !== 'running' && this.waiters.has(job.jobId)) {
      const group = this.waiters.get(job.jobId);this.waiters.delete(job.jobId);
      for (const waiter of group) {
        if (job.status === 'completed') waiter.resolve(job.result);
        else {const error = new Error(job.error?.message || job.message);error.code = job.error?.code;waiter.reject(error);}
      }
    }
    if (!this.waiters.size) {clearTimeout(this.poll);this.poll = 0;}
  }
  waitJob(jobId) {
    const promise = new Promise((resolve,reject) => {const group = this.waiters.get(jobId) || [];group.push({resolve,reject});this.waiters.set(jobId,group);});
    this.receive(this.state);this.pollState();return promise.then(result=>result?.jobResult?this.jobResult(jobId):result);
  }
  async jobResult(jobId) {
    let offset=0,entries=[],first;
    do {const page=await this.client.call('job.result',{jobId,offset,limit:20});first ||= page;
      if(page.shape==='value')return page.value;
      entries.push(...page.entries);if(page.nextOffset==null)break;
      if(page.nextOffset<=offset)throw Error('结果分页未能继续');offset=page.nextOffset;
    } while(true);
    return first.shape==='list'?entries:{...first.meta,rows:entries};
  }
  pollState() {
    if (!this.waiters.size || this.poll || this.closed) return;
    // Read-only resynchronization; no mutation request is ever retried.
    this.poll = setTimeout(async () => {
      this.poll = 0;
      try {this.receive(await this.client.call('app.state'));} catch (error) {this.dispatchEvent(new CustomEvent('error',{detail:error.message}));}
      this.pollState();
    },2000);
  }
  async start(action, params = {}) {
    await this.init();return this.client.call(action,params,{timeout:['folder.choose','result.export','sync.tool'].includes(action) ? 0 : 10000});
  }
  async request(action, params = {}) {
    const response = await this.start(action,params);
    if (action === 'app.state') {this.receive(response);return response.summary;}
    if(response?.jobId)return this.waitJob(response.jobId);
    if(this.client.version!==2)return response;
    if(action==='review.details'&&response.detailCounts) {
      await Promise.all(['tracks','subtitles','warnings','basis'].map(async section=>{
        const total=response.detailCounts[section];
        if(!Number.isSafeInteger(total)||total<0||total>20000)throw Error('详情数量无效，请刷新后重试。');
        const entries=[];let offset=0;
        while(offset<total) {
          const page=await this.start('review.detailPage',{...params,section,offset,limit:20});
          if(page.rowId!==params.rowId||page.section!==section||page.total!==total||page.offset!==offset||
             !Array.isArray(page.entries)||!page.entries.length||page.entries.length>total-offset)throw Error('详情已变化，请刷新后重试。');
          const next=offset+page.entries.length;
          if(page.nextOffset!==(next<total?next:null))throw Error('详情分页未能继续，请重试。');
          entries.push(...page.entries);offset=next;
        }
        if(section==='tracks')response.embedded.tracks=entries;else response[section]=entries;
      }));
      return response;
    }
    const field=Array.isArray(response?.rows)?'rows':Array.isArray(response?.items)?'items':action==='folder.list'?'entries':null;
    if(field&&response.nextOffset!=null) {
      const end=(params.offset||0)+(params.limit||20);let offset=response.nextOffset;
      while(offset<end) {
        const page=await this.client.call(action,{...params,offset,limit:end-offset});
        response[field].push(...page[field]);if(page.nextOffset==null)break;
        if(page.nextOffset<=offset)throw Error('列表分页未能继续');offset=page.nextOffset;
      }
    }
    if(action==='review.query'&&response.idsPaged) {
      const ids=[];let offset=0;
      while(offset<response.total){const page=await this.client.call('review.ids',{...params,offset,limit:200});
        ids.push(...page.ids);if(!page.ids.length)throw Error('列表索引未能继续');offset+=page.ids.length;}
      response.ids=ids;
    }
    return response;
  }
  async load(command = 'restore') {
    await this.init();
    if (command === 'choose' || command === 'append') {
      const params = command === 'append' ? {appendTo:this.state.summary.folderId} : {};
      const response = await this.request('folder.choose',params);
      if (response.cancelled || response.unchanged) {
        if (response.unchanged) this.dispatchEvent(new Event('duplicatefolders'));
        return {cancelled:true};
      }
      await this.request('app.state');command = 'scan';
    }
    if (command === 'scan' || (command === 'restore' && this.state.summary.folderPending && !this.state.busy)) {
      const options = command === 'restore' ? this.state.summary.options : this.readOptions?.() || this.state.summary.options;
      await this.request('scan.start',{folderId:this.state.summary.folderId,...options});
    } else if (this.state.busy && this.state.job) {
      try {await this.waitJob(this.state.job.jobId);} catch (error) {if (!['CANCELLED','STALE_PLAN'].includes(error.code)) throw error;}
    }
    return this.request('app.state');
  }
}
