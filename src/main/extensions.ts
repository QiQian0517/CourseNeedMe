import { extensions, type ExtensionId } from '../shared/extensions'
import type { IpcDeps } from './ipc'

export class NativeExtensions {
  classicInstalled = false
  private readonly lifecycle: Record<ExtensionId, (active: boolean) => void>
  constructor(private deps: IpcDeps, cancelFrames: () => void, cancelSpatial: () => void, disable: (id:'memory'|'skill'|'fast_response') => void) {
    this.lifecycle = {
      classic: active => {
        if (!active) deps.browser.classic.stop()
        else for (const origin of deps.settings.get().classicSites) deps.browser.updateClassic(origin, true)
      },
      memory: active => { if (!active) disable('memory') },
      skill: active => { if (!active) disable('skill') },
      fast_response: active => { if (!active) disable('fast_response') },
      spatial: active => { if (!active) cancelSpatial() },
      video: active => {
        const { browser, downloads, transcribe } = deps
        if (!active) {
          cancelFrames()
          for (const task of downloads.list()) downloads.control('pause', task.id)
          const { models, jobs } = transcribe.state()
          for (const model of models) if (model.downloading) transcribe.pauseModel(model.id)
          for (const job of jobs) if (job.status === 'waiting' || job.status === 'running')
            transcribe.control('cancel', job.id)
        }
        browser.setVideoEnabled(active)
      }
    }
  }

  videoReady():boolean {
    return this.deps.transcribe.state().models.some(model=>model.ready&&!model.downloading)
  }
  checkVideoModels(){
    if(this.deps.settings.enabled('video')&&!this.videoReady())this.set('video',false)
  }
  set(id: ExtensionId, active: boolean): void {
    if (!extensions.some(e => e.id === id) || typeof active !== 'boolean') throw Error('未知拓展或无效状态')
    const { settings } = this.deps
    if(id==='classic'&&active&&!this.classicInstalled)throw Error('请在拓展 → 搜索下载旧版网页兼容')
    if(id==='video'&&active&&!this.videoReady())throw Error('缺少必要组件，请在设置下载至少一款转写模型（推荐 SenseVoice）')
    if (settings.enabled(id) === active) return
    const disabledExtensions = settings.get().disabledExtensions.filter(key => key !== id)
    if (!active) disabledExtensions.push(id)
    settings.update({ disabledExtensions })
    try { this.lifecycle[id](active) }
    finally { this.deps.broadcastSettings() }
  }

  check(method: string, patch?: unknown): void {
    if (method === 'settings.update' && patch && typeof patch === 'object' && ('disabledExtensions' in patch || 'classicSites' in patch))
      throw Error('请在拓展页面管理开关')
    // Editing preferences in the trusted shell does not activate a plugin.
    if (['settings.chooseDir','settings.openDir','settings.chooseFfmpeg','classic.site','settings.downloadModel','settings.pauseModel','settings.deleteModel', 'settings.removeAcceleration','transcribe.selectModel'].includes(method)) return
    for (const ext of extensions) {
      if (this.deps.settings.enabled(ext.id)) continue
      if (ext.ipcPrefixes.some(p => method.startsWith(p)) ||
          (method === 'settings.update' && ext.id!=='video' && patch && typeof patch === 'object' && ext.settings.some(k => k in patch)))
        throw Error(ext.name + '拓展已关闭')
    }
  }
}
