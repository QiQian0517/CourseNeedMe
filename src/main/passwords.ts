import { showChooser, type Account, type Choice } from './loginChooser'
import { app, ipcMain, safeStorage, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { PAGE_CHANNEL } from '../shared/page'
import type { SettingsStore } from './settings'
import type { Browser } from './browser'

interface Login {
  origin: string
  username: string
  password: string
}

async function requireEncryption(): Promise<void> {
  const ready = await safeStorage.isAsyncEncryptionAvailable()
  const backend = process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : null
  if (!ready || backend === 'basic_text' || backend === 'unknown') throw new Error('系统安全存储不可用')
}

// 只有主进程能访问密文。站点也存在加密内容中，防止将一个站点的记录移到另一个站点。
export class Passwords {
  private db?: DatabaseSync
  private closePicker?: () => void
  private request = 0
  private writing = Promise.resolve()

  private pending?: {
    wc: WebContents
    origin: string
    id: string
    stage: 'prepared' | 'submitted' | 'offered'
    username: string
    updating: boolean
    secret: Buffer
  }
  private expiry?: ReturnType<typeof setTimeout>

  private get enabled(): boolean { return this.settings.get().passwordManagerEnabled }

  constructor(private browser: Browser, private settings: SettingsStore, private broadcast: () => void) {
    browser.onPickerNavigation = () => this.cancelPicker()
    browser.onLoginContextChange = () => this.reset()
    ipcMain.on(PAGE_CHANNEL.loginEdited, event => {
      if (this.pending?.stage === 'prepared' && event.sender === this.pending.wc &&
          event.senderFrame === event.sender.mainFrame) this.reset()
    })
    ipcMain.on(PAGE_CHANNEL.loginClose, event => {
      if (event.sender === this.browser.activeTab?.wc && event.senderFrame === event.sender.mainFrame) this.cancelPicker()
    })
    ipcMain.on(PAGE_CHANNEL.loginAttempt, event => {
      const wc = event.sender
      if (!this.enabled || event.senderFrame !== wc.mainFrame || !wc.isFocused()) return
      const origin = this.origin(wc)
      if (!origin) return
      const prepared = this.pending
      if (prepared?.wc === wc && prepared.origin === origin && prepared.stage === 'prepared') {
        prepared.stage = 'submitted'
      } else {
        this.reset()
        return
      }
      this.timeout()
    })

    ipcMain.on(PAGE_CHANNEL.loginResult, (event, success: boolean) => {
      const attempt = this.pending
      if (!this.enabled || !attempt || attempt.stage !== 'submitted' || attempt.wc !== event.sender ||
          event.senderFrame !== event.sender.mainFrame) return
      if (success !== true || !this.origin(event.sender)) return this.reset()
      attempt.stage = 'offered'
      this.timeout()
      this.browser.send('password-offer', {
        id: attempt.id, origin: attempt.origin, saved: attempt.updating, username: attempt.username
      })
    })
    ipcMain.handle(PAGE_CHANNEL.loginFocus, async (event, point: { left: number; top: number; bottom: number }) => {
      const wc = event.sender
      const frame = event.senderFrame
      const win = browser.window
      const tab = browser.activeTab
      const origin = this.origin(wc)
      if (!win || !tab || !origin || !frame || frame !== wc.mainFrame || !wc.isFocused() ||
          !point || ![point.left, point.top, point.bottom].every(Number.isFinite)) return null
      this.cancelPicker()
      const revision = this.request
      const valid = () => !wc.isDestroyed() && this.request === revision && frame === wc.mainFrame &&
        this.origin(wc) === origin && !win.isDestroyed()
      try {
        let accounts = this.enabled ? await this.list(origin) : null
        if (!valid() || !wc.isFocused()) return null
        const bounds = tab.view.getBounds()
        const zoom = wc.getZoomFactor()
        const anchor = {
          x: Math.round(bounds.x + point.left * zoom),
          y: Math.round(bounds.y + point.bottom * zoom + 5),
          top: Math.round(bounds.y + point.top * zoom)
        }
        if (anchor.top < bounds.y || anchor.top > bounds.y + bounds.height) return null
        const choice = await new Promise<Choice | null>(resolve => {
          this.closePicker = showChooser(win, anchor, origin, accounts, async () => {
            if (!valid()) throw new Error('页面已改变')
            await requireEncryption()
            if (!valid()) throw new Error('页面已改变')
            this.settings.update({ passwordManagerEnabled: true })
            this.broadcast()
            accounts = await this.list(origin)
            return accounts
          }, resolve)
        })
        if (!choice || !valid() || !this.enabled || !accounts) return null
        this.closePicker = undefined
        if (choice.id !== undefined) {
          const record = this.rows(origin).find(row => row.id === choice.id)
          if (!record || !accounts.some(row => row.id === choice.id)) return null
          const login = await this.unlock(record)
          if (!valid() || !this.rows(origin).some(row => row.id === choice.id)) return null
          this.reset()
          wc.focus()
          return { ...login, prepared: false }
        }
        if (!choice.username || !choice.password) return null
        const login = { origin, username: choice.username.trim(), password: choice.password }
        const secret = await this.encrypt(login)
        if (!valid()) return null
        this.prepare(wc, login, secret, accounts)
        wc.focus()
        return { ...login, prepared: true }
      } catch {
        this.browser.send('toast', { level: 'error', message: '无法使用密码，请检查系统安全存储' })
        return null
      }
    })
  }

  private cancelPicker(): void {
    this.request++
    this.closePicker?.()
    this.closePicker = undefined
  }

  private prepare(wc: WebContents, login: Login, secret: Buffer, accounts: Account[]): void {
    this.reset()
    this.pending = { wc, id: randomUUID(), origin: login.origin, stage: 'prepared', secret,
      username: login.username, updating: accounts.some(item => item.username === login.username) }
    this.timeout()
  }

  private timeout(): void {
    clearTimeout(this.expiry)
    this.expiry = setTimeout(() => this.reset(), 90000)
  }

  reset(): void {
    this.cancelPicker()
    clearTimeout(this.expiry)
    if (this.pending?.stage === 'offered') this.browser.send('password-offer', null)
    this.pending?.secret?.fill(0)
    this.pending = undefined
  }

  dismiss(id: string): void {
    if (this.pending?.id === id) this.reset()
  }

  async confirm(id: string): Promise<void> {
    const attempt = this.pending
    if (!this.enabled || !attempt || attempt.id !== id || attempt.stage !== 'offered' || !this.origin(attempt.wc))
      throw new Error('保存提示已失效')
    const encrypted = attempt.secret
    // 单点登录可能已跳转至其他域名，始终绑定到提交时的来源，不向落地页发送凭据。
    await this.store(attempt.origin, encrypted, () => attempt === this.pending && !!this.origin(attempt.wc))
    this.reset()
  }

  private database(): DatabaseSync {
    if (!this.db) {
      const db = new DatabaseSync(join(app.getPath('userData'), 'passwords.sqlite'))
      db.exec('PRAGMA secure_delete=ON')
      const version = db.prepare('PRAGMA user_version').get()?.user_version
      if (version === 0) {
        // 旧表按网站唯一。原样迁移密文，账号仍只保存在加密内容中。
        db.exec(`BEGIN IMMEDIATE;
          CREATE TABLE IF NOT EXISTS logins (id INTEGER PRIMARY KEY, origin TEXT NOT NULL, secret BLOB NOT NULL);
          ALTER TABLE logins RENAME TO previous_logins;
          CREATE TABLE logins (id INTEGER PRIMARY KEY AUTOINCREMENT, origin TEXT NOT NULL, secret BLOB NOT NULL);
          INSERT INTO logins SELECT id,origin,secret FROM previous_logins;
          DROP TABLE previous_logins;
          CREATE INDEX by_origin ON logins(origin);
          PRAGMA user_version=1;
          COMMIT;`)
      }
      this.db = db
    }
    return this.db
  }

  private origin(wc?: WebContents): string | null {
    const tab = this.browser.activeTab
    if (!tab || tab.incognito || tab.failedUrl || tab.wc.isDestroyed() || (wc && tab.wc !== wc)) return null
    try {
      const url = new URL(tab.wc.getURL())
      if (url.origin !== tab.wc.mainFrame.origin || url.origin !== new URL(tab.url).origin) return null
      if (url.protocol === 'https:') return url.origin
      // 仅独立的开发冒烟测试允许使用指定的回环模拟站点。
      if (!app.isPackaged && process.argv.includes('--smoke') && process.env.VD_SMOKE_USERDATA &&
          url.hostname === '127.0.0.1' && url.origin === process.env.VD_SMOKE_A) return url.origin
    } catch { return null }
    return null
  }

  private rows(origin?: string) {
    const sql = 'SELECT id,origin,secret FROM logins' + (origin ? ' WHERE origin=?' : '') + ' ORDER BY origin,id DESC'
    return this.database().prepare(sql).all(...(origin ? [origin] : [])) as unknown as
      Array<{ id: number; origin: string; secret: Uint8Array }>
  }

  private async unlock(row: { origin: string; secret: Uint8Array }): Promise<Login> {
    await requireEncryption()
    const { result } = await safeStorage.decryptStringAsync(Buffer.from(row.secret))
    const login: Login = JSON.parse(result)
    if (login.origin !== row.origin || !login.username || !login.password) throw new Error('记录无效')
    return login
  }

  site() {
    const origin = this.origin()
    return origin ? { origin, saved: this.enabled && this.rows(origin).length > 0 } : null
  }

  async list(origin?: string): Promise<Account[]> {
    return Promise.all(this.rows(origin).map(async row => ({
      id: row.id, origin: row.origin, username: (await this.unlock(row)).username
    })))
  }

  remove(id: number): void {
    if (!Number.isSafeInteger(id)) throw new Error('无效记录')
    this.reset()
    this.database().prepare('DELETE FROM logins WHERE id=?').run(id)
    this.browser.send('password-changed', undefined)
  }

  private async encrypt(login: Login): Promise<Buffer> {
    if (typeof login.username !== 'string' || typeof login.password !== 'string' ||
        !login.username.trim() || !login.password || login.username.length > 512 || login.password.length > 4096)
      throw new Error('账号信息无效')
    try {
      await requireEncryption()
      return await safeStorage.encryptStringAsync(JSON.stringify({ ...login, username: login.username.trim() }))
    } catch { throw new Error('系统安全存储不可用，密码未保存') }
  }

  private store(origin: string, encrypted: Buffer, valid: () => boolean): Promise<void> {
    const operation = this.writing.then(async () => {
      const { username } = await this.unlock({ origin, secret: encrypted })
      const previous = (await this.list(origin)).find(row => row.username === username)
      if (!valid()) throw new Error('页面已切换')
      const db = this.database()
      db.exec('BEGIN IMMEDIATE')
      try {
        if (previous) db.prepare('DELETE FROM logins WHERE id=?').run(previous.id)
        db.prepare('INSERT INTO logins(origin,secret) VALUES (?,?)').run(origin, encrypted)
        db.exec('COMMIT')
      } catch (err) {
        db.exec('ROLLBACK')
        throw err
      }
      this.browser.send('password-changed', undefined)
    })
    this.writing = operation.catch(() => {})
    return operation
  }

  async save(origin: string, username: string, password: string, prepare = false): Promise<void> {
    const tab = this.browser.activeTab
    if (!this.enabled || !tab || !origin || origin !== this.origin()) throw new Error('当前页面无效')
    const frame = tab.wc.mainFrame
    const login: Login = { origin, username: username.trim(), password }
    const encrypted = await this.encrypt(login)
    if (!this.enabled || this.browser.activeTab !== tab || this.origin() !== origin || tab.wc.mainFrame !== frame)
      throw new Error('页面已切换，密码未保存')
    const valid = () => this.enabled && this.browser.activeTab === tab && this.origin() === origin && tab.wc.mainFrame === frame
    this.reset()
    if (prepare) {
      const accounts = await this.list(origin)
      if (!valid()) throw new Error('页面已切换')
      this.prepare(tab.wc, login, encrypted, accounts)
    } else {
      await this.store(origin, encrypted, valid)
    }
    if (valid()) frame.send(PAGE_CHANNEL.loginFill, { ...login, prepared: prepare })
  }
}
