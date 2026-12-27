export class WorkspaceStore extends EventTarget {
  constructor(adapter) {
    super(); this.adapter = adapter; this.filters = {search: '', status: 'all', fileType: '', sortKey: 'name', sortDir: 'asc'};
    this.summary = {scanId:null,revision:0,counts: {all: 0}}; this.view = {total: 0, ids: []}; this.selectedId = null; this.details = null; this.detailsError = ''; this.loading = false; this.mutating = false; this.error = ''; this.ticket = 0;this.selectionTicket = 0;
    adapter.addEventListener('loading', event => this.dispatchEvent(new CustomEvent('loading', {detail: event.detail})));
    adapter.addEventListener('disconnect', event => {this.error = event.detail;this.loading = false;this.ticket++;this.selectionTicket++;this.changed();});
  }
  get busy() {return Boolean(this.adapter.closed) || this.loading || Boolean(this.adapter.state?.busy);}
  params(extra = {}) {return {scanId: this.summary.scanId, revision: this.summary.revision, ...extra};}
  changed(reset = false) {this.dispatchEvent(new CustomEvent('change',{detail:{reset}}));}
  async load(scenario) {
    if (this.loading) return;
    this.loading = true;this.ticket++;this.selectionTicket++; this.error = '';this.detailsError = '';this.cancelled = false; this.dispatchEvent(new Event('busy'));
    try {
      const summary = await this.adapter.load(scenario);
      this.cancelled = Boolean(summary.cancelled);
      if (!this.cancelled) {this.summary = summary;this.selectedId = null;this.filters.search = '';this.filters.status = 'all';this.filters.fileType = '';}
      await this.refresh(!this.cancelled);
    } catch (error) {
      if (error.code === 'CANCELLED') {this.cancelled = true;await this.refresh(true);}
      else if (['choose','append'].includes(scenario) && !this.adapter.closed &&
               this.summary.folderId && this.adapter.state?.summary?.folderId === this.summary.folderId) {
        this.cancelled = true;
        this.dispatchEvent(new CustomEvent('error',{detail:error.message}));
      }
      else {this.summary = this.adapter.state?.summary || this.summary;this.error = error.message;this.view = {total:0,ids:[]};this.details = null;this.selectedId = null;}
    } finally {this.loading = false;this.changed(!this.cancelled);}
  }
  async refresh(reset = false) {
    const ticket = ++this.ticket;this.selectionTicket++;
    const summary = await this.adapter.request('app.state');
    const view = await this.adapter.request('review.query', {scanId:summary.scanId,revision:summary.revision,...this.filters, offset: 0, limit: 1,includeIds:true});
    if (ticket !== this.ticket) return;
    const selectedId = view.ids.includes(this.selectedId) ? this.selectedId : view.ids[0] || null;
    let details = null, detailsError = '';
    try {if (selectedId) details = await this.adapter.request('review.details', {scanId:summary.scanId,revision:summary.revision,rowId:selectedId});}
    catch (error) {detailsError = error.message;}
    if (ticket !== this.ticket) return;
    this.summary = summary;this.view = view;this.selectedId = selectedId;this.details = details;this.detailsError = detailsError;this.error = '';
    // load and mutate publish once in finally, when controls can be enabled.
    if (!this.loading) this.changed(reset);
  }
  async select(rowId) {
    if (!this.view.ids.includes(rowId) || this.busy) return;
    const ticket = ++this.selectionTicket;
    try {
      const details = await this.adapter.request('review.details', this.params({rowId}));
      if (ticket !== this.selectionTicket || this.busy) return;
      this.selectedId = rowId;this.details = details;this.detailsError = '';this.dispatchEvent(new Event('selection'));
    } catch (error) {
      if (ticket === this.selectionTicket && !this.busy) {
        this.selectedId = rowId;this.details = null;this.detailsError = error.message;
        this.dispatchEvent(new Event('selection'));
      }
    }
  }
  async filter(patch) {
    if (this.busy) return;
    Object.assign(this.filters,patch);
    const ticket = this.ticket + 1;
    try {await this.refresh(true);if(ticket===this.ticket)this.filterFailed = false;}
    catch (error) {
      if (ticket!==this.ticket) return;
      this.filterFailed = true;
      throw error;
    }
  }
  async mutate(action, extra = {}) {
    if (this.busy) throw new Error('请等待当前任务结束。');
    if (!this.selectedId) throw new Error('请先选择一个视频。');
    this.mutating = true;this.loading = true;this.ticket++;this.selectionTicket++;this.dispatchEvent(new Event('busy'));
    try {await this.adapter.request(action, this.params({rowId: this.selectedId, ...extra}));await this.refresh();}
    finally {this.mutating = false;this.loading = false;this.changed();}
  }
  async rows(offset, limit) {return (await this.adapter.request('review.query', this.params({...this.filters, offset, limit,includeIds:false}))).rows;}
}
