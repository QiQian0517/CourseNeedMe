// Native extension protocol v1. Only bundled, explicitly registered contributions are accepted.
export interface NativeExtension {
  id: string
  name: string
  icon: string
  logo?: { family?: 'fa-solid' | 'fa-brands'; color?: string; activeBackground?: string; activeColor?: string; radius?: number }
  toolbar?: {
    position: 'before-history' | 'after-history'
    label: string
    title: string
    activeTitle: string
    disabledTitle: string
    icon?: string
  }
  description: string
  apiVersion: 1
  panels: readonly { id: string; icon: string; label: string }[]
  toolPrefixes: readonly string[]
  ipcPrefixes: readonly string[]
  settings: readonly string[]
}

export const extensions = [{
  id: 'video', icon: 'fa-photo-film', name: '视频理解', apiVersion: 1,
  description: '识别和下载网页视频，截取片段、提取字幕并在本地转写。AI 可对当前普通标签页录屏、录音和定时截帧。',
  panels: [
    { id: 'videos', icon: 'fa-photo-film', label: '当前页面视频' },
    { id: 'downloads', icon: 'fa-download', label: '下载任务' },
    { id: 'transcribe', icon: 'fa-closed-captioning', label: '转写' }
  ],
  toolPrefixes: ['video_', 'screen_', 'record_', 'audio_clip', 'clip_', 'download_', 'model_', 'transcript_', 'task_', 'cache_clear'],
  ipcPrefixes: ['videos.', 'downloads.', 'transcribe.', 'settings.chooseDir', 'settings.openDir',
    'settings.chooseFfmpeg', 'settings.download', 'settings.pauseModel', 'settings.deleteModel', 'settings.removeAcceleration'],
  settings: ['downloadDir', 'ffmpegPath', 'maxConcurrent', 'segmentConcurrency', 'remuxToMp4']
}, {
  id: 'spatial', name: '图形与空间理解', apiVersion: 1, icon: 'fa-cube',
  description: '供 AI 读取画布、查询和选择三维对象、测量距离与调整视角。实际能力取决于网页查看器。',
  panels: [], toolPrefixes: ['canvas_', 'camera_', 'scene_'], ipcPrefixes: [], settings: []
}, {
  id:'memory', name:'长期记忆', icon:'fa-brain', apiVersion:1,
  description:'保存偏好、事实与踩坑经验，按关键词或网站检索本地 Markdown 笔记。',
  panels:[{id:'memory',icon:'fa-brain',label:'长期记忆'}],
  toolPrefixes:['memory'],ipcPrefixes:['memory.'],settings:[]
}, {
  id:'skill', name:'工作流（SKILL）', icon:'fa-book-open', apiVersion:1,
  description:'以标准 SKILL.md 管理可复用的操作步骤。可单独阅读、编辑、导入和导出。',
  panels:[{id:'skill',icon:'fa-book-open',label:'工作流（SKILL）'}],
  toolPrefixes:['skill','workflow_find','workflow_get','workflow_save','workflow_manage'],ipcPrefixes:['skill.'],settings:[]
}, {
  id:'fast_response', name:'快速响应', icon:'fa-bolt', apiVersion:1,
  description:'在本机监听网页事件和画面变化，按条件立即执行。无需记忆或技能即可运行。',
  panels:[{id:'fast_response',icon:'fa-bolt',label:'快速响应'}],
  toolPrefixes:['fast_response','workflow_fast_response','workflow_help','workflow_run','workflow_validate','workflow_status','workflow_result','workflow_cancel'],ipcPrefixes:['fast_response.'],settings:[]
}, {
  id: 'classic', name: '旧版网页兼容', apiVersion: 1, icon: 'fa-internet-explorer',
  logo: { family: 'fa-brands', activeColor: 'var(--text-2)', activeBackground: 'color-mix(in srgb, var(--text-2) 16%, transparent)' },
  toolbar: {
    position: 'before-history', label: '兼容模式', title: '为当前网站开启兼容模式（Ruffle · Flash）',
    activeTitle: '关闭兼容模式并刷新此网站的标签页', disabledTitle: '兼容模式仅适用于普通网页'
  },
  description: '使用 Ruffle 播放本地 SWF 或指定网站的 Flash 课件，并提供旧式事件接口。',
  panels: [], toolPrefixes: [], ipcPrefixes: ['classic.'], settings: ['classicSites']
}] as const satisfies readonly NativeExtension[]

export type ExtensionId = typeof extensions[number]['id']
export type PanelId = typeof extensions[number]['panels'][number]['id']
export const extensionPanels = extensions.flatMap(ext => ext.panels.map(panel => ({...panel, owner: ext.id})))
// Reject ambiguous registrations before any UI or AI tools become available.
function unique(names: string[]) {
  if (new Set(names).size !== names.length) throw Error('拓展注册名称冲突')
}
unique(extensions.map(e => e.id))
unique(['ai','extensions','settings','history', ...extensionPanels.map(p => p.id)])
for (const prefixes of [extensions.flatMap(e => [...e.toolPrefixes]), extensions.flatMap(e => [...e.ipcPrefixes])]) {
  if (prefixes.some((p,i) => !p || prefixes.some((q,j) => j !== i && q.startsWith(p))))
    throw Error('拓展接口前缀冲突')
}
export const ownerOfTool = (name: string) => extensions.find(ext => ext.toolPrefixes.some(p => name.startsWith(p)))
export const entryName = (id: ExtensionId) => 'extension_' + id
export function enabled(settings: {disabledExtensions: string[]} | null, id: ExtensionId) {
  return !!settings && !settings.disabledExtensions.includes(id)
}

export function extensionLogo(ext: NativeExtension) { return ext.logo }
