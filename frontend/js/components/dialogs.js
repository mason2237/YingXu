import {mountStylePanel} from './style-panel.js';
import {modal} from '../../vendor/design-systems/modal.js';
import {appearance} from '../appearance.js';
import {AppearancePreview} from './appearance-preview.js';

const $ = id => document.getElementById(id);
export class WorkspaceDialogs {
  constructor(store, effects, {load, toast, mutate, feedback}) {
    Object.assign(this, {store, effects, load, toast, mutate, feedback}); this.page = 0;
    this.modals = {};
    for (const name of ['appearance', 'candidate', 'preview', 'history', 'scan-options', 'folders', 'needs', 'duplicates', 'updates'].filter(name => $(`${name}-dialog`))) {
      this.modals[name] = modal($(`${name}-dialog`), {reduced: () => effects.reduced, fadeClose: name === 'appearance', focusFallback: () => $('file-list').focus({preventScroll:true}), onClose: () => {
        if (name === 'preview') {store.adapter.request('preview.discard',this.plan?.snapshotId ? {snapshotId:this.plan.snapshotId} : {}).catch(error => toast(error.message,{tone:'error'}));if (this.plan) this.plan.canExecute = false;this.syncExecution?.();feedback.workflow(store.busy ? 1 : 2);}
      }});
    }
    for (const [id, key] of [['mist-setting', 'mistEnabled'], ['glass-setting', 'glassEnabled'], ['glass-strength', 'strength'], ['particle-setting', 'particlesEnabled'], ['motion-setting', 'reducedMotion'], ['lighting-setting','lighting'], ['native-hdr-setting','nativeHdr']]) {
      $(id)?.addEventListener('change', event => appearance.update({[key]: event.target.type === 'checkbox' ? event.target.checked : event.target.value}, event.target));
    }
    this.stylePanel=mountStylePanel(appearance,effects);
    this.previewScene=new AppearancePreview(appearance,effects);
    effects.onChange = () => {this.effectStatus();feedback.notice.refreshMotion();feedback.refreshMotion();}; this.effectStatus();
    appearance.addEventListener('error', () => this.effectStatus());
  }
  effectStatus() {
    const stats = this.effects.stats();
    $('glass-setting').checked = appearance.state.glassEnabled; $('glass-strength').value = stats.strength;
    $('particle-setting').checked = appearance.state.particlesEnabled; $('motion-setting').checked = this.effects.manualReduced;
    $('mist-setting').checked = appearance.state.mistEnabled;
    $('effect-status').textContent=stats.reduced?'已减少动态，保留操作状态提示。':
      stats.effectsLevel==='light'?'轻量模式已暂停折射、雾效和粒子。':
      stats.glassEnabled&&stats.glassMode!=='webgl2'?'当前使用兼容玻璃效果。':'移动指针或点「预览动效」查看效果。';
    $('glass-strength').disabled = !appearance.state.glassEnabled;
    if ($('lighting-setting')) $('lighting-setting').value = appearance.state.lighting;
    if ($('native-hdr-setting')) $('native-hdr-setting').checked = appearance.state.nativeHdr;
    if ($('native-hdr-status')) {
      const output = appearance.state.displayOutput || {};
      $('native-hdr-status').textContent = output.host === 'electron'
        ? output.hdrConfigured ? 'WebGPU HDR 已配置 · 实际输出待验证；文字保持普通白点' : `Electron HDR：${output.hdrReason || (output.systemHdrEnabled ? '正在验证浮点输出' : '当前系统未启用 HDR')}`
        : output.nativeHdrActive
        ? `系统 HDR 输出中 · scRGB 16 位浮点 · SDR 白电平 ${output.sdrWhiteNits} nit · 高光与局部泛光随光影档位调整`
        : output.host === 'qt-quick' ? '当前为 SDR 输出；HDR 需要显示器及 Windows HDR 同时启用。' : '兼容容器：SDR 输出；系统 HDR 请使用原生入口。';
    }
    $('particle-preview').disabled = this.effects.reduced;
    $('motion-description').textContent = this.effects.motion.matches ? '系统已开启减少动画，当前自动简化' : '停用位移、光波和弹性动画';
    this.stylePanel.sync();this.previewScene.sync();
  }
  open(name, origin) {if (name === 'appearance') this.effectStatus();this.modals[name].open(origin);}
}
