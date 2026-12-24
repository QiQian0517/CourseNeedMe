import { app, shell, type WebContents } from 'electron'
import { promises as fs, watch, type FSWatcher } from 'node:fs'
import { dirname, join } from 'node:path'
import { checkHistory, resolvePackages, satisfies } from './pluginResolve'
import type { PluginChoice, PluginFeatures, PluginLearningPack, PluginPermissionGroup, PluginState, Registry } from '../shared/plugins'
import type { IpcDeps } from './ipc'
import type { NativeExtensions } from './extensions'
import { setClassicAssets } from './classic'
import { catalog, loadPackage, localFile, fetchPin, remote, source, type Package } from './pluginPackage'
import type { MouseCurve } from './automation/mouseCurve'

type Entry = Package & { folder: string; world: number; stamp: string }
const message = (e: unknown) => String(e instanceof Error ? e.message : e).slice(0, 240)
let worldId = 10000
export class Plugins {
  private root = join(app.getPath('userData'), 'plugins')
  private prefs = join(app.getPath('userData'), 'plugin-grants.json')
  private controller?: AbortController
  private libraries = new Map<string, Registry>()
  private requests = new Map<string, Promise<Registry>>()
  private catalogPath = join(app.getPath('userData'), 'plugin-catalog.json')
  private bindings = new Map<string, { folder: string; revision: string; registry?: string }>()
  private bindingPath = join(app.getPath('userData'), 'plugin-sources.json')
  private featurePath = join(app.getPath('userData'), 'plugin-features.json')
  private grants = new Map<string, string>()
  private features = new Map<string, Partial<PluginFeatures>>()
  private items = new Map<string, Entry>()
  private errors: string[] = []
  private attached = new Map<WebContents, Set<number>>()
  private watcher?: FSWatcher
  private timer?: NodeJS.Timeout
  private poll?: NodeJS.Timeout
  private pending = Promise.resolve()
  private closed = false
  private previous = ''
  constructor(
    private deps: IpcDeps,
    private native: NativeExtensions,
    private onChange?: () => void,
  ) {
    deps.browser.mouseCurves = () => this.activeMouseCurves()
  }

  activeMouseCurves(): MouseCurve[] {
    return this.ordered()
      .filter((e) => this.active(e) && this.featureEnabled(e, 'mouseCurves'))
      .flatMap((e) => e.mouseCurves)
  }
  private learningPackOf(e: Entry): PluginLearningPack | undefined {
    if (!e.learning.memory.length && !e.learning.skills.length) return
    return {
      id: e.info.id,
      name: e.info.name,
      revision: e.revision,
      enabled: this.active(e),
      memory: e.learning.memory,
      skills: e.learning.skills,
    }
  }
  learningPacks(): PluginLearningPack[] {
    return this.ordered()
      .map((e) => this.learningPackOf(e))
      .filter((pack): pack is PluginLearningPack => !!pack)
  }
  learningPack(id: string, revision: string) {
    return this.queue(async () => {
      await this.scan(true)
      const e = this.items.get(id)
      if (!e || e.revision !== revision) throw Error('插件已变化，请重新检查')
      const pack = this.learningPackOf(e)
      if (!pack) throw Error('插件未提供内置记忆或 SKILL')
      return pack
    })
  }
  autoApprovePermission(key: string): boolean {
    return this.ordered().some(
      (e) =>
        this.active(e) &&
        e.info.automation?.autoApprove === key &&
        this.featureEnabled(e, 'autoApprove'),
    )
  }
  setAutoApprovePermission(key: string, value: boolean) {
    return this.queue(async () => {
      await this.scan(true)
      const previous = new Map<string, Partial<PluginFeatures> | undefined>()
      for (const e of this.ordered()) {
        if (!this.active(e) || e.info.automation?.autoApprove !== key) continue
        if (this.featureEnabled(e, 'autoApprove') === value) continue
        previous.set(e.info.id, this.features.get(e.info.id))
        this.features.set(e.info.id, { ...this.features.get(e.info.id), autoApprove: value })
      }
      if (!previous.size) return
      try {
        await this.persistFeatures()
      } catch (err) {
        for (const [id, before] of previous) {
          if (before) this.features.set(id, before)
          else this.features.delete(id)
        }
        throw err
      }
      this.notify()
    })
  }
  activePermissionGroups(): PluginPermissionGroup[] {
    return this.ordered()
      .filter((e) => this.active(e) && e.info.id !== 'classic' && e.info.permissions.length > 0)
      .map((e) => ({ id: e.info.id, name: e.info.name, permissions: e.info.permissions }))
  }
  activePrompts(): string[] {
    return this.ordered()
      .filter((e) => this.active(e) && e.info.id !== 'classic')
      .flatMap((e) => e.info.prompts)
  }
  private queue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.pending.then(task)
    this.pending = next.then(
      () => {},
      () => {},
    )
    return next
  }
  private async ensure() {
    await fs.mkdir(this.root, { recursive: true })
    if (!(await fs.lstat(this.root)).isDirectory()) throw Error('插件根目录不能是链接')
  }
  async start() {
    try {
      this.grants = new Map(JSON.parse(await fs.readFile(this.prefs, 'utf8')))
    } catch {}
    try {
      this.libraries = new Map(JSON.parse(await fs.readFile(this.catalogPath, 'utf8')))
    } catch {}
    try {
      this.bindings = new Map(JSON.parse(await fs.readFile(this.bindingPath, 'utf8')))
    } catch {}
    try {
      this.features = new Map(JSON.parse(await fs.readFile(this.featurePath, 'utf8')))
    } catch {}
    this.deps.browser.pluginReady = (wc) => this.attach(wc)
    this.deps.browser.pluginForget = (wc) => this.attached.delete(wc)
    await this.scan()
    const refresh = () => {
      if (!this.closed) void this.queue(() => this.scan()).catch(() => {})
    }
    try {
      this.watcher = watch(this.root, { recursive: true }, () => {
        clearTimeout(this.timer)
        this.timer = setTimeout(refresh, 350)
      })
      this.watcher.on('error', () => this.watcher?.close())
    } catch {}
    this.poll = setInterval(refresh, 4000)
    app.once('before-quit', () => {
      this.closed = true
      this.cancel()
      this.watcher?.close()
      clearTimeout(this.timer)
      clearInterval(this.poll)
    })
  }
  state(): PluginState {
    return {
      libraries: [...this.libraries.values()].filter((p) => p.url).map(({ url, name }) => ({ url, name })),
      errors: this.errors,
      items: Array.from(this.items.values(), (e) => ({
        ...e.info,
        registry: this.bindings.get(e.info.id)?.registry,
        revision: e.revision,
        folder: e.folder,
        features: {
          mouseCurves: this.featureEnabled(e, 'mouseCurves'),
          autoApprove: this.featureEnabled(e, 'autoApprove'),
        },
        official:
          e.info.id === 'classic' ||
          (e.verified &&
            this.libraries
              .get('')
              ?.plugins.some(
                (p) => p.id === e.info.id && p.versions.some((v) => v.sha256 === e.info.sha256),
              ) === true),
        enabled: this.active(e),
      })),
    }
  }
  private active(e: Entry) {
    return e.info.id === 'classic'
      ? this.deps.settings.enabled('classic')
      : this.grants.get(e.info.id) === e.revision
  }
  private featureEnabled(e: Entry, feature: keyof PluginFeatures) {
    return this.features.get(e.info.id)?.[feature] ?? feature === 'mouseCurves'
  }
  private notify() {
    const state = this.state(),
      serialized = JSON.stringify(state)
    if (this.previous !== serialized) {
      this.previous = serialized
      this.deps.browser.send('plugins', state)
      this.onChange?.()
    }
    return state
  }
  private async persist() {
    await fs.writeFile(this.prefs + '.tmp', JSON.stringify([...this.grants]))
    await fs.rename(this.prefs + '.tmp', this.prefs)
  }
  private async persistFeatures() {
    await fs.writeFile(this.featurePath + '.tmp', JSON.stringify([...this.features]), 'utf8')
    await fs.rename(this.featurePath + '.tmp', this.featurePath)
  }
  private ordered() {
    const visited = new Set<string>(),
      entries: Entry[] = []
    const visit = (e: Entry) => {
      if (visited.has(e.info.id)) return
      visited.add(e.info.id)
      for (const pin of e.info.dependencies) {
        const child = this.items.get(pin.id)
        if (child) visit(child)
      }
      entries.push(e)
    }
    for (const entry of this.items.values()) visit(entry)
    return entries
  }
  private async fingerprint(dir: string, names: Iterable<string>) {
    const parts: string[] = []
    for (const name of names) {
      let path = dir
      for (const segment of name.split('/')) {
        path = join(path, segment)
        const s = await fs.lstat(path)
        if (s.isSymbolicLink()) throw Error('禁止符号链接')
        parts.push([s.ino, s.size, s.mtimeMs, s.ctimeMs].join(':'))
      }
    }
    return parts.join('|')
  }
  private async scan(force = false, installed?: { id: string; registry: string; revision: string }) {
    const next = new Map<string, Entry>()
    this.errors = []
    try {
      await this.ensure()
      const folders = await fs.readdir(this.root, { withFileTypes: true })
      for (const f of folders.sort((a, b) => a.name.localeCompare(b.name))) {
        if (f.name.startsWith('.') || (!f.isDirectory() && !f.isSymbolicLink())) continue
        const dir = join(this.root, f.name)
        try {
          if (f.isSymbolicLink()) throw Error('禁止链接目录')
          const old = [...this.items.values()].find((e) => e.folder === f.name)
          let entry = old
          if (
            force ||
            !old ||
            (await this.fingerprint(dir, old.files.keys()).catch(() => '')) !== old.stamp
          ) {
            const pkg = await loadPackage((name, max) => localFile(dir, name, max))
            const stamp = await this.fingerprint(dir, pkg.files.keys())
            entry = {
              ...pkg,
              folder: f.name,
              stamp,
              world: old?.revision === pkg.revision ? old.world : worldId++,
            }
          }
          if (!entry) continue
          const previous = next.get(entry.info.id)
          if (previous) {
            const id = entry.info.id
            const keep = this.bindings.get(id)?.folder === f.name ? entry : previous
            const other = keep === entry ? previous : entry
            this.errors.push(
              'ID 冲突 · ' +
                id +
                ' 已从 ' +
                keep.folder +
                ' 加载，忽略 ' +
                other.folder +
                '。请更改新插件 ID。',
            )
            if (keep === previous) continue
          }
          const conflict = [...next.values()].find(
            (other) =>
              other.info.id !== entry.info.id &&
              other.info.permissions.some((used) =>
                entry.info.permissions.some((item) => item.key === used.key),
              ),
          )
          if (conflict) {
            const key = entry.info.permissions.find((item) =>
              conflict.info.permissions.some((used) => used.key === item.key),
            )?.key
            const rank = (candidate: Entry) =>
              (this.active(candidate) ? 2 : 0) +
              (this.items.get(candidate.info.id)?.folder === candidate.folder ? 1 : 0)
            const loser = rank(entry) > rank(conflict) ? conflict : entry
            const winner = loser === entry ? conflict : entry
            if (loser === conflict) next.delete(conflict.info.id)
            this.errors.push(
              '权限标识冲突 · ' +
                loser.folder +
                ' 的权限 ' +
                key +
                ' 已被 ' +
                winner.folder +
                ' 使用，忽略该插件。',
            )
            if (loser === entry) continue
          }
          next.set(entry.info.id, entry)
        } catch (err) {
          this.errors.push(f.name + ' · ' + message(err))
        }
      }
    } catch (err) {
      this.errors.push(message(err))
    }
    const before = JSON.stringify([...this.bindings])
    const bindings = new Map<string, { folder: string; revision: string; registry?: string }>()
    for (const [id, entry] of next) {
      const old = this.bindings.get(id)
      const registry =
        installed?.id === id && installed.revision === entry.revision
          ? installed.registry
          : old?.folder === entry.folder && old.revision === entry.revision
            ? old.registry
            : undefined
      bindings.set(id, { folder: entry.folder, revision: entry.revision, registry })
    }
    this.bindings = bindings
    const after = JSON.stringify([...bindings])
    const old = this.items
    this.items = next
    const classic = next.get('classic')
    this.native.classicInstalled = !!classic
    setClassicAssets(classic?.files)
    if (!classic && this.deps.settings.enabled('classic')) this.native.set('classic', false)
    for (const [id, entry] of old) {
      if (next.get(id)?.world === entry.world) continue
      this.grants.delete(id)
      this.detach(entry)
    }
    const previousGrants = this.grants.size
    this.reconcile()
    for (const id of this.grants.keys())
      if (next.get(id)?.revision !== this.grants.get(id)) this.grants.delete(id)
    if (this.grants.size !== previousGrants || [...old].some(([id, e]) => next.get(id)?.world !== e.world))
      await this.persist()
    if (before !== after) {
      await fs.writeFile(this.bindingPath + '.tmp', after)
      await fs.rename(this.bindingPath + '.tmp', this.bindingPath)
    }
    this.attachAll()
    return this.notify()
  }
  reconcile() {
    for (const e of this.ordered()) {
      if (!this.active(e)) continue
      if (
        e.info.dependencies.some((pin) => {
          const dep = this.items.get(pin.id)
          return !dep || !this.active(dep) || !satisfies(dep, pin)
        })
      ) {
        this.grants.delete(e.info.id)
        this.detach(e)
      }
    }
    this.notify()
  }
  private users(id: string) {
    return [...this.items.values()].filter((p) => p.info.dependencies.some((pin) => pin.id === id))
  }
  private attachAll() {
    for (const wc of this.deps.browser.pluginPages()) this.attach(wc)
  }
  private attach(wc: WebContents) {
    if (wc.isDestroyed() || !/^https?:\/\//.test(wc.getURL())) return
    const origin = new URL(wc.getURL()).origin
    for (const e of this.ordered()) {
      if (
        !this.active(e) ||
        e.info.id === 'classic' ||
        !e.info.matches.some((m) => m === '<all_urls>' || m === origin)
      )
        continue
      const worlds = this.attached.get(wc) ?? new Set<number>()
      if (worlds.has(e.world)) continue
      this.attached.set(wc, worlds)
      worlds.add(e.world)
      const code = `(()=>{
        if(location.origin!==${JSON.stringify(origin)})return
        const controller=new AbortController()
        const signal=controller.signal
        globalThis.__cnmStop=()=>controller.abort()
        for(const css of ${JSON.stringify(e.styles)}){
          const style=document.createElement('style')
          style.textContent=css
          document.documentElement.append(style)
          signal.addEventListener('abort',()=>style.remove())
        }
        ${e.scripts.join('\n;\n')}
      })()`
      void wc.executeJavaScriptInIsolatedWorld(e.world, [{ code }]).catch((err) => {
        if (this.attached.get(wc) === worlds && worlds.has(e.world))
          this.deps.browser.send('toast', {
            level: 'error',
            message: e.info.name + ' 执行失败 · ' + message(err),
          })
      })
    }
  }
  private detach(e: Entry) {
    for (const [wc, worlds] of this.attached) {
      if (!worlds.delete(e.world) || wc.isDestroyed()) continue
      void wc
        .executeJavaScriptInIsolatedWorld(e.world, [{ code: 'globalThis.__cnmStop?.()' }])
        .catch(() => {})
      // A fresh document discards timers, observers and all mutations, even for uncooperative scripts.
      if (e.scripts.length) wc.reload()
    }
  }
  async open() {
    await this.ensure()
    const error = await shell.openPath(this.root)
    if (error) throw Error(error)
  }
  refresh() {
    return this.queue(() => this.scan(true))
  }
  toggle(id: string, value: boolean, revision: string) {
    return this.queue(async () => {
      await this.scan(true)
      const e = this.items.get(id)
      if (!e || id === 'classic' || typeof value !== 'boolean' || e.revision !== revision)
        throw Error('插件已变化，请重新检查')
      if (value)
        for (const pin of e.info.dependencies) {
          const dep = this.items.get(pin.id)
          if (!dep || !satisfies(dep, pin)) throw Error('请先补齐依赖 ' + pin.id + ' ' + pin.version)
          if (!this.active(dep)) throw Error('请先检查并开启依赖 ' + dep.info.name)
        }
      if (value) this.grants.set(id, e.revision)
      else this.grants.delete(id)
      try {
        await this.persist()
      } catch (err) {
        this.grants.delete(id)
        this.detach(e)
        this.notify()
        throw err
      }
      if (value) this.attachAll()
      else {
        this.detach(e)
        this.reconcile()
        await this.persist()
      }
      return this.notify()
    })
  }
  feature(id: string, feature: keyof PluginFeatures, value: boolean, revision: string) {
    return this.queue(async () => {
      await this.scan(true)
      const e = this.items.get(id)
      if (!e || e.revision !== revision) throw Error('插件已变化，请重新检查')
      if ((feature !== 'mouseCurves' && feature !== 'autoApprove') || typeof value !== 'boolean')
        throw Error('无效插件功能')
      if (feature === 'mouseCurves' ? !e.info.automation?.mouseCurves : !e.info.automation?.autoApprove)
        throw Error('插件未提供此功能')
      if (!this.active(e)) throw Error('请先开启插件')
      const previous = this.features.get(id)
      this.features.set(id, { ...previous, [feature]: value })
      try {
        await this.persistFeatures()
      } catch (err) {
        if (previous) this.features.set(id, previous)
        else this.features.delete(id)
        throw err
      }
      return this.notify()
    })
  }
  remove(id: string, revision: string) {
    return this.queue(async () => {
      await this.scan()
      const e = this.items.get(id)
      if (!e || e.revision !== revision) throw Error('插件已变化或不可删除')
      const user = this.users(id)[0]
      if (user) throw Error(user.info.name + ' 正在依赖此版本，请先删除该插件')
      const dir = join(this.root, e.folder)
      if (dirname(dir) !== this.root || !(await fs.lstat(dir)).isDirectory()) throw Error('插件路径异常')
      await shell.trashItem(dir)
      if (this.features.delete(id)) await this.persistFeatures()
      return this.scan()
    })
  }
  private transfer(file: string, signal: AbortSignal) {
    return {
      signal,
      progress: (loaded: number, total: number) =>
        this.deps.browser.send('plugins.progress', { file, loaded, total }),
    }
  }
  cancel() {
    this.controller?.abort()
  }
  onNativeChange() {
    return this.queue(async () => {
      this.reconcile()
      await this.persist()
    })
  }
  private async saveLibraries() {
    await fs.writeFile(this.catalogPath + '.tmp', JSON.stringify([...this.libraries]), 'utf8')
    await fs.rename(this.catalogPath + '.tmp', this.catalogPath)
    return this.notify()
  }
  cached(url: string) {
    return this.libraries.get(url) ?? null
  }
  forget(url: string) {
    this.requests.delete(url)
    return this.queue(async () => {
      if (!url) throw Error('不能删除官方目录')
      this.libraries.delete(url)
      return this.saveLibraries()
    })
  }
  list(url = ''): Promise<Registry> {
    const pending = this.requests.get(url)
    if (pending) return pending
    const loading: Promise<Registry> = catalog(url)
      .then((registry) =>
        this.queue(async () => {
          if (this.requests.get(url) !== loading) throw Error('已取消刷新')
          checkHistory(this.libraries.get(url), registry)
          this.libraries.set(url, registry)
          await this.saveLibraries()
          return registry
        }),
      )
      .finally(() => {
        if (this.requests.get(url) === loading) this.requests.delete(url)
      })
    this.requests.set(url, loading)
    return loading
  }
  async install(kind: 'official' | 'github' | 'repair', value: string, choice: PluginChoice = {}) {
    if (this.controller) throw Error('已有插件正在下载')
    const controller = (this.controller = new AbortController())
    try {
      return await this.download(kind, value, choice, controller.signal)
    } catch (err) {
      if (controller.signal.aborted) throw Error('已取消下载')
      throw err
    } finally {
      this.controller = undefined
    }
  }
  private async download(
    kind: 'official' | 'github' | 'repair',
    value: string,
    choice: PluginChoice,
    signal: AbortSignal,
  ) {
    let pkg: Package
    const transfer = (name: string) => this.transfer(name, signal)
    if (kind === 'official') {
      const cached = choice.sha256 ? this.cached(choice.registry ?? '') : null
      const meta = (cached ?? (await this.list(choice.registry))).plugins.find((e) => e.id === value)
      const local = this.items.get(value)
      if (local) {
        const origin = this.bindings.get(value)?.registry
        const sameSource = origin === (choice.registry ?? '') || (value === 'classic' && !choice.registry)
        if (
          !sameSource ||
          !meta?.versions.some((v) => v.sha256 === local.info.sha256 && v.version === local.info.version)
        )
          throw Error('ID 冲突：' + value + ' 来自其他来源，禁止覆盖')
      }
      const selected = choice.version
        ? meta?.versions.find((v) => v.version === choice.version)
        : meta?.versions.at(-1)
      if (!selected || (choice.sha256 && selected.sha256 !== choice.sha256))
        throw Error('找不到指定的插件版本，请刷新')
      pkg = await fetchPin({ ...selected, id: value }, transfer)
    } else if (kind === 'github') {
      const base = source(value)
      pkg = await loadPackage((file, max) => remote(base + file, max, transfer(file)))
    } else if (kind === 'repair') {
      const local = this.items.get(value)
      if (!local) throw Error('未安装该插件')
      pkg = local
    } else throw Error('无效来源')
    const id = pkg.info.id
    const existing = this.items.get(id)
    if (existing && kind !== 'repair' && (kind !== 'official' || existing.revision !== choice.replace))
      throw Error('插件 ID 已被占用：' + id + '，未覆盖原插件')
    const graph = await resolvePackages(pkg, this.items, (pin) => fetchPin(pin, transfer))
    return this.queue(async () => {
      await this.scan()
      signal.throwIfAborted()
      const current = this.items.get(id)
      if (current?.revision !== existing?.revision || current?.folder !== existing?.folder)
        throw Error('安装期间插件已变化，请重试')
      const packages: Package[] = []
      for (const [key, dependency] of graph) {
        const installed = this.items.get(key)
        if (installed?.revision === dependency.revision) continue
        if (installed) {
          if (key !== id || installed.revision !== choice.replace) throw Error(key + ' 已存在其他版本')
          const user = this.users(id)[0]
          if (user) throw Error(user.info.name + ' 依赖当前版本，请先处理依赖')
        }
        packages.push(dependency)
      }
      if (!packages.length) return this.notify()
      await this.ensure()
      const temp = await fs.mkdtemp(join(this.root, '.download-'))
      const moved: string[] = []
      let backup = ''
      try {
        for (const entry of packages) {
          const folder = join(temp, entry.info.id)
          for (const [file, data] of entry.files) {
            const path = join(folder, file)
            await fs.mkdir(dirname(path), { recursive: true })
            await fs.writeFile(path, data, { flag: 'wx' })
          }
        }
        signal.throwIfAborted()
        for (const entry of packages) {
          const key = entry.info.id
          if (key === id && current) {
            const original = join(this.root, current.folder)
            if (dirname(original) !== this.root || !(await fs.lstat(original)).isDirectory())
              throw Error('旧插件目录发生变化')
            const target = join(this.root, '.backup-' + Date.now() + '-' + key)
            await fs.rename(original, target)
            backup = target
          }
          const dest = join(this.root, key)
          if (
            await fs.lstat(dest).then(
              () => true,
              () => false,
            )
          )
            throw Error('目录已存在：' + key)
          await fs.rename(join(temp, key), dest)
          moved.push(key)
        }
      } catch (err) {
        for (const key of moved.reverse()) await fs.rename(join(this.root, key), join(temp, key))
        if (backup && current) await fs.rename(backup, join(this.root, current.folder))
        throw err
      } finally {
        await fs.rm(temp, { recursive: true, force: true })
      }
      if (backup) {
        if (id === 'classic') this.native.set('classic', false)
        await shell
          .trashItem(backup)
          .catch(() =>
            this.deps.browser.send('toast', { level: 'info', message: '旧版本保留在插件目录的隐藏备份中' }),
          )
      }
      return this.scan(
        false,
        kind === 'official' ? { id, registry: choice.registry ?? '', revision: pkg.revision } : undefined,
      )
    })
  }
}
