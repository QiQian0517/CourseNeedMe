import { aiViewportModes, aspectRatios, resolutions } from '../shared/viewport'
import { extensions, extensionPanels, enabled, type ExtensionId } from '../shared/extensions'
import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute } from 'node:path'
import type { Settings } from '../shared/types'

export const DEFAULT_SETTINGS: Settings = {
  /** 留空表示使用系统的「下载」文件夹 */
  downloadDir: '',
  maxConcurrent: 3,
  segmentConcurrency: 6,
  ffmpegPath: '',
  remuxToMp4: true,
  searchEngine: 'bing',
  developerMode: false,
  pointerTrail: 0,
  autoApproveAsk: false,
  aiViewportMode: 'fixed',
  aiResolution: '1920×1080',
  aiAspectRatio: '16:9',
  passwordManagerEnabled: false,
  sidebarOpen: true,
  sidebarWidth: 400,
  disabledExtensions: ['classic'],
  classicSites: [],
  activeView: 'videos'
}

const NUMERIC_RANGE: Partial<Record<keyof Settings, [number, number]>> = {
  maxConcurrent: [1, 6],
  segmentConcurrency: [1, 16],
  sidebarWidth: [300, 900]
}

const ENUM_VALUES: Partial<Record<keyof Settings, readonly string[]>> = {
  aiViewportMode: aiViewportModes,
  aiResolution: resolutions,
  aiAspectRatio: aspectRatios,
  searchEngine: ['bing', 'baidu', 'google', 'duckduckgo'],
  activeView: [...extensionPanels.map(p => p.id), 'extensions', 'history', 'ai', 'settings', 'developer']
}

export class SettingsStore {
  private data: Settings

  readonly freshProfile:boolean
  constructor(private readonly file: string) {
    this.freshProfile=!existsSync(file)&&!existsSync(file+".ai-ask")
    const saved = this.read()
    this.data = { ...DEFAULT_SETTINGS, ...saved }
    if (!Array.isArray(saved.classicSites) && Array.isArray(saved.disabledExtensions))
      this.data.disabledExtensions = [...saved.disabledExtensions, 'classic']
    if(Array.isArray(this.data.disabledExtensions)&&this.data.disabledExtensions.includes('learning'))
      this.data.disabledExtensions.push('memory','skill','fast_response')
    if(String(this.data.activeView)==='learning')this.data.activeView='memory'
    this.data = this.sanitize(this.data)
  }

  private read(): Partial<Settings> {
    try {
      if (!existsSync(this.file)) return {}
      const parsed: unknown = JSON.parse(readFileSync(this.file, 'utf8'))
      return parsed && typeof parsed === 'object' ? (parsed as Partial<Settings>) : {}
    } catch {
      return {}
    }
  }

  /** 渲染进程传来的 patch 不可信：只接受已知字段、类型匹配且取值合法的内容。 */
  private sanitize(source: Settings | Record<string, unknown>): Settings {
    const result = { ...DEFAULT_SETTINGS }
    const values = source as Record<string, unknown>
    for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
      const fallback = DEFAULT_SETTINGS[key]
      const value = values[key]
      if (key === 'classicSites') {
        result.classicSites = Array.isArray(value) ? value.filter(v => typeof v === 'string' && /^https?:\/\//.test(v)) : []
        continue
      }
      if (key === 'disabledExtensions') {
        result.disabledExtensions = extensions.filter(e => Array.isArray(value) && value.includes(e.id)).map(e => e.id)
        continue
      }
      if (typeof value !== typeof fallback) continue
      if (key === 'pointerTrail' && ![0,5,10,20].includes(value as number)) continue
      const range = NUMERIC_RANGE[key]
      if (range) {
        const n = Math.round(Number(value))
        if (!Number.isFinite(n)) continue
        result[key] = Math.min(range[1], Math.max(range[0], n)) as never
        continue
      }
      const allowed = ENUM_VALUES[key]
      if (allowed) {
        if (typeof value !== 'string' || !allowed.includes(value)) continue
        result[key] = value as never
        continue
      }
      if (key === 'downloadDir' && !isAbsolute(String(value))) continue
      result[key] = value as never
    }
    if (!result.developerMode && result.activeView === 'developer') result.activeView = 'settings'
    if (extensionPanels.some(p => p.id === result.activeView && !enabled(result, p.owner))) result.activeView = 'extensions'
    return result
  }

  enabled(id: ExtensionId): boolean { return enabled(this.data, id) }

  // Keep AI grants outside the general settings.update patch. Only the current
  // catalog is covered; new executable extension types must not inherit this grant.
  private get modelGrantFile(): string {
    return this.file + '.ai-models'
  }

  readExtraPermissions():string[] {
    try{
      const keys=JSON.parse(readFileSync(this.file+'.ai-extra','utf8'))
      return Array.isArray(keys)?keys:[]
    }catch{return []}
  }
  writeExtraPermissions(keys:string[]){
    const path=this.file+'.ai-extra'
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path+'.tmp',JSON.stringify(keys),{mode:0o600})
    renameSync(path+'.tmp',path)
  }

  readBulkMode(): 'off' | 'ask' | 'allow' {
    try {
      const mode = readFileSync(this.file + '.ai-bulk', 'utf8')
      return mode === 'ask' || mode === 'allow' ? mode : 'off'
    } catch { return 'off' }
  }
  writeBulkMode(mode: 'off' | 'ask' | 'allow') {
    const path = this.file + '.ai-bulk'
    if (mode === 'off') return rmSync(path, { force: true })
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path + '.tmp', mode, { mode: 0o600 })
    renameSync(path + '.tmp', path)
  }

  readAsk(): string[] {
    try {
      const keys=JSON.parse(readFileSync(this.file+'.ai-ask','utf8'))
      return Array.isArray(keys)?keys:[]
    } catch {return []}
  }
  writeAsk(keys:string[]) {
    const path=this.file+'.ai-ask'
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path+'.tmp',JSON.stringify(keys),{mode:0o600})
    renameSync(path+'.tmp',path)
  }

  get aiUploadsAllowed(): boolean {
    try { return readFileSync(this.file+'.ai-uploads','utf8')==='uploads-v1' }
    catch { return false }
  }

  setAiUploadsAllowed(enabled:boolean):void {
    const file=this.file+'.ai-uploads'
    if (!enabled) return rmSync(file,{force:true})
    mkdirSync(dirname(file),{recursive:true})
    writeFileSync(file,'uploads-v1',{mode:0o600})
  }

  get aiExtensionsAllowed(): boolean {
    try { return readFileSync(this.modelGrantFile, 'utf8') === 'models-v1' }
    catch { return false }
  }

  setAiExtensionsAllowed(enabled: boolean): void {
    if (!enabled) {
      rmSync(this.modelGrantFile, { force: true })
      return
    }
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.modelGrantFile, 'models-v1', { mode: 0o600 })
  }

  get(): Settings {
    return { ...this.data }
  }

  /** 实际使用的下载目录（系统默认或用户设置）。 */
  get downloadDir(): string {
    return this.data.downloadDir || app.getPath('downloads')
  }

  update(patch: Record<string, unknown>): Settings {
    const next = this.sanitize({ ...this.data, ...patch })
    if (next.downloadDir !== this.data.downloadDir && next.downloadDir) {
      try {
        mkdirSync(next.downloadDir, { recursive: true })
      } catch {
        // 目录建不出来时保留旧设置，交给调用方提示。
        next.downloadDir = this.data.downloadDir
      }
    }
    this.data = next
    this.save()
    return this.get()
  }

  private save(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      const tmp = `${this.file}.tmp`
      writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8')
      renameSync(tmp, this.file)
    } catch {
      // 写不进配置文件时仍然沿用内存中的设置。
    }
  }
}
