import type { Rectangle, WebContents } from 'electron'
import type { Browser } from '../browser'

const modifier = new Map<string, 'control' | 'shift' | 'alt' | 'meta'>([
  ['Control', 'control'], ['Shift', 'shift'], ['Alt', 'alt'], ['Meta', 'meta']
])
const normalize = (key: string) => key === 'Ctrl' ? 'Control' : key.length === 1 ? key.toUpperCase() : key
const label = (key: string) => key === 'Control' ? 'Ctrl' : key

export class AiKeyboard {
  private owner?: WebContents
  private held = new Map<string, () => void>()
  private target?: Rectangle

  constructor(private browser: Browser) {
    browser.aiModifiers = wc => wc === this.owner ? this.modifiers() : []
  }

  private modifiers() {
    return [...this.held.keys()].flatMap(key => modifier.get(key) ?? [])
  }

  private render() {
    if (!this.held.size) {
      this.browser.aiPointer.finishTyping()
      return
    }
    this.browser.aiPointer.keyHint([...this.held.keys()].map(label).join(' + '), this.target)
  }

  release(only?: WebContents, keys?: string[]) {
    const wc = this.owner
    if (!wc || (only && only !== wc)) return
    const selected = keys?.map(normalize)
    for (const key of [...this.held.keys()].reverse()) {
      if (selected && !selected.includes(key)) continue
      const done = this.held.get(key)!
      this.held.delete(key)
      if (!wc.isDestroyed())
        this.browser.sendAiInput(wc, { type: 'keyUp', keyCode: key, modifiers: this.modifiers() })
      done()
    }
    if (!this.held.size) this.owner = undefined
    this.render()
  }

  clipboardShortcut(name:string,keys:string[]) {
    if(name==='keyboard_up')return ''
    const all=[...this.held.keys(),...keys.map(normalize)]
    return ((all.some(k=>k==='Control'||k==='Meta') && all.some(k=>['C','V','X'].includes(k))) ||
      (all.includes('Shift')&&all.includes('Delete')))?all.join(' + '):''
  }
  async run(wc: WebContents, name: string, args: Record<string, any>,
    check: () => void, target: () => Promise<Rectangle | null>,clipboard=false) {
    if (this.owner && this.owner !== wc) this.release()
    if (name === 'keyboard_up') {
      this.release(wc, args.keys)
      return { held: [...this.held.keys()] }
    }
    const keys = (args.keys as string[]).map(normalize)
      .sort((a, b) => Number(modifier.has(b)) - Number(modifier.has(a)))
    const combined = [...this.held.keys(), ...keys]
    if (new Set(combined).size !== combined.length || combined.length > 8) throw Error('按键重复或过多')
    if(!clipboard && this.clipboardShortcut(name,args.keys))throw Error('未授权系统剪贴板快捷键')
    const rect = await target()
    check()
    const tab = this.browser.activeTab!
    const bounds = tab.view.getBounds()
    const scale = tab.fit * wc.getZoomFactor()
    this.target = rect ? {x: bounds.x + rect.x * scale, y: bounds.y + rect.y * scale,
      width: rect.width * scale, height: rect.height * scale} : undefined
    this.owner = wc
    let finish!: () => void
    const released = new Promise<void>(resolve => { finish = resolve })
    const pending = new Set(keys)
    const timer = setTimeout(() => this.release(wc, [...pending]), args.holdMs)
    try {
      for (const key of keys) {
        check()
        this.held.set(key, () => {
          pending.delete(key)
          if (!pending.size) { clearTimeout(timer); finish() }
        })
        const modifiers = this.modifiers()
        this.browser.sendAiInput(wc, {type: 'keyDown', keyCode: key, modifiers})
        if (modifiers.every(m => m === 'shift') && (key.length === 1 || key === 'Space' || key === 'Enter')) {
          const char = key === 'Space' ? ' ' : key === 'Enter' ? '\r' : modifiers.includes('shift') ? key : key.toLowerCase()
          this.browser.sendAiInput(wc, {type: 'char', keyCode: char, modifiers})
        }
      }
      this.render()
      if (name === 'keyboard_press') {
        await released
        check()
      }
      return { held: [...this.held.keys()] }
    } catch (error) {
      clearTimeout(timer)
      this.release()
      throw error
    }
  }
}
