import { app, net } from 'electron'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { extensions } from '../shared/extensions'
import { compareVersions, type PluginPin, type PluginInfo, type Registry } from '../shared/plugins'
import { classicDigests } from './official'

const digest = z.string().regex(/^[0-9a-f]{64}$/)
const part = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/
export const safeName = (s: string) =>
  part.test(s) && !s.endsWith('.') && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])([.]|$)/i.test(s)
const filename = z.string().refine((s) => s.split('/').length <= 6 && s.split('/').every(safeName))
const label = z.string().trim().min(1).max(100)
const version = z
  .string()
  .max(80)
  .regex(/^(?:0|[1-9][0-9]*)[.](?:0|[1-9][0-9]*)[.](?:0|[1-9][0-9]*)$/, '版本号必须是 x.x.x，数字不带前导零')
const id = z
  .string()
  .regex(/^[a-z][a-z0-9_-]{1,63}$/)
  .refine(safeName)
const online = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      const u = new URL(value)
      return (
        u.protocol === 'https:' &&
        !u.username &&
        !u.password &&
        !u.port &&
        !u.hash &&
        !u.search &&
        u.hostname.includes('.') &&
        !/^(?:[0-9.]+|.*[.](?:local|internal|localhost))$/.test(u.hostname)
      )
    } catch {
      return false
    }
  }, '需要公开 HTTPS 文件地址')
const release = z
  .object({ version, url: online.refine((v) => v.endsWith('/plugin.json')), sha256: digest })
  .strict()
const dependency = release.extend({ id })
const description = z.object({
  id,
  name: label,
  author: label,
  description: z.string().min(1).max(600),
  keywords: z.array(label).min(1).max(50),
})
const registry = z.object({
  schemaVersion: z.literal(1),
  name: label,
  plugins: z
    .array(
      description.extend({
        versions: z
          .array(release)
          .min(1)
          .refine(
            (items) => items.every((p, i) => !i || compareVersions(items[i - 1].version, p.version) < 0),
            '版本必须严格递增，不能重复或乱序',
          ),
      }),
    )
    .refine((items) => new Set(items.map((p) => p.id)).size === items.length, '目录含重复插件 ID'),
})
const meta = description.extend({
  apiVersion: z.literal(1),
  version,
  keywords: description.shape.keywords.optional().default([]),
  dependencies: z.array(dependency).max(64).default([]),
  matches: z
    .array(
      z
        .string()
        .max(300)
        .refine((s) => {
          if (s === '<all_urls>') return true
          try {
            return /^https?:\/\//.test(s) && new URL(s).origin === s
          } catch {
            return false
          }
        }),
    )
    .max(64),
})
const manifest = meta
  .extend({
    scripts: z.array(filename).max(32).default([]),
    styles: z.array(filename).max(32).default([]),
    files: z.record(filename, digest).default({}),
  })
  .strict()
const repo = 'QiQian0517/CourseNeedMe'
const raw = 'https://raw.githubusercontent.com/'
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const MB = 1024 * 1024
const limit = 128 * 1024
export type Transfer = { signal: AbortSignal; progress: (loaded: number, total: number) => void }
let preferApi = false
export async function remote(url: string, max: number, transfer?: Transfer) {
  const sources = [url]
  if (url.startsWith(raw)) {
    const [owner, project, ref, ...parts] = url.slice(raw.length).split('/')
    if (owner && project && ref && parts.length && [owner, project, ref, ...parts].every(safeName))
      sources.push(
        'https://api.github.com/repos/' +
          owner +
          '/' +
          project +
          '/contents/' +
          parts.join('/') +
          '?ref=' +
          ref,
      )
  }
  if (preferApi && sources.length > 1) sources.reverse()
  sources.push(sources[0])
  let failure: unknown
  for (const address of sources) {
    transfer?.signal.throwIfAborted()
    try {
      const bytes = await request(address, max, transfer)
      if (url.startsWith(raw)) preferApi = address.startsWith('https://api.github.com/')
      return bytes
    } catch (err) {
      failure = err
      if (
        err instanceof Error &&
        (/文件过大/.test(err.message) || (!url.startsWith(raw) && /HTTP 4(?!29)/.test(err.message)))
      )
        break
    }
  }
  throw Error(
    new URL(url).pathname.split('/').pop() +
      ' · ' +
      (failure instanceof Error ? failure.message : '下载失败'),
  )
}
async function request(url: string, max: number, transfer?: Transfer) {
  const timeout = AbortSignal.timeout(/\.wasm(?:[?]|$)/.test(url) ? 120000 : 25000)
  const connect = new AbortController()
  const timer = setTimeout(() => connect.abort(), url.startsWith(raw) ? 7500 : 20000)
  const response = await net
    .fetch(url, {
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      headers: url.startsWith('https://api.github.com/repos/')
        ? { Accept: 'application/vnd.github.raw+json' }
        : {},
      signal: AbortSignal.any([connect.signal, timeout, ...(transfer ? [transfer.signal] : [])]),
    })
    .finally(() => clearTimeout(timer))
  if (!response.ok || !response.body) throw Error('下载失败 HTTP ' + response.status + '，请检查插件地址')
  const reader = response.body.getReader(),
    chunks: Buffer[] = []
  const length = Number(response.headers.get('content-length')) || 0
  let size = 0,
    last = 0
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    if ((size += value.byteLength) > max) {
      await reader.cancel()
      throw Error('插件文件过大')
    }
    chunks.push(Buffer.from(value))
    if (size !== length && Date.now() - last > 120) {
      transfer?.progress(size, length)
      last = Date.now()
    }
  }
  transfer?.progress(size, size)
  return Buffer.concat(chunks)
}
export function source(link: string) {
  if (link.endsWith('/plugin.json')) return new URL('.', online.parse(link)).href
  const u = new URL(link.trim().replace(/\/$/, ''))
  const [owner, repoName, tree, ref, ...sub] = u.pathname.slice(1).split('/')
  if (
    u.origin !== 'https://github.com' ||
    u.username ||
    u.password ||
    u.search ||
    u.hash ||
    !owner ||
    !repoName ||
    ![owner, repoName, ...sub].every(safeName) ||
    (tree !== undefined && (tree !== 'tree' || !ref || !safeName(ref)))
  )
    throw Error('请输入公开 GitHub 仓库或 tree 目录链接')
  return raw + [owner, repoName.replace(/\.git$/, ''), ref || 'HEAD', ...sub].join('/') + '/'
}
export async function localFile(dir: string, file: string, max: number) {
  let path = dir
  for (const key of ['', ...file.split('/')]) {
    path = join(path, key)
    const stat = await fs.lstat(path)
    if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()))
      throw Error('插件不允许链接或特殊文件')
    if (stat.isFile() && stat.size > max) throw Error('插件文件过大')
  }
  const bytes = await fs.readFile(path)
  if (bytes.length > max) throw Error('插件文件过大')
  return bytes
}
function officialFile(file: string, max: number, transfer?: Transfer) {
  return app.isPackaged || !process.env.VD_SMOKE_USERDATA || process.env.CNM_LIVE_PLUGINS
    ? remote(raw + repo + '/main/plugins/' + file, max, transfer)
    : localFile(join(__dirname, '../../plugins'), file, max)
}
export async function catalog(url = '', transfer?: Transfer): Promise<Registry> {
  if (url) {
    online.parse(url)
    if (!url.endsWith('.json')) throw Error('请填写公开 HTTPS 索引文件地址')
  }
  const bytes = await (url ? remote(url, 2 * MB, transfer) : officialFile('index.json', 2 * MB, transfer))
  const index = registry.parse(JSON.parse(bytes.toString()))
  return { ...index, url }
}
export function fetchPin(pin: PluginPin, transfer: (name: string) => Transfer) {
  return loadPackage((file, max) => {
    if (
      !app.isPackaged &&
      process.env.VD_SMOKE_USERDATA &&
      !process.env.CNM_LIVE_PLUGINS &&
      pin.id === 'classic' &&
      pin.version === '1.0.1'
    )
      return officialFile('classic/' + file, max)
    return remote(new URL(file, pin.url).href, max, transfer(pin.id + ' / ' + file))
  }, pin)
}
type Read = (file: string, max: number) => Promise<Buffer>
export async function loadPackage(read: Read, expected?: PluginPin) {
  const bytes = await read('plugin.json', limit)
  const sha256 = hash(bytes)
  const m = manifest.parse(JSON.parse(bytes.toString()))
  if (expected && (expected.version !== m.version || expected.id !== m.id || expected.sha256 !== sha256))
    throw Error('目录版本已变化，请刷新后重试')
  const classic = m.id === 'classic'
  if (classic ? !classicDigests.has(sha256) : extensions.some((e) => e.id === m.id))
    throw Error('保留标识或官方清单校验失败')
  if (!classic && (!m.matches.length || !(m.scripts.length + m.styles.length)))
    throw Error('请声明 matches 和脚本或样式')
  const names = new Set([...m.scripts, ...m.styles, ...Object.keys(m.files)])
  if (
    names.size > 64 ||
    new Set(['plugin.json', ...Array.from(names, (n) => n.toLowerCase())]).size !== names.size + 1
  )
    throw Error('文件过多或文件名冲突')
  const verified = [...names].every((name) => !!m.files[name])
  if (expected && !verified) throw Error('版本化插件必须提供所有文件的校验值')
  const files = new Map([['plugin.json', bytes]])
  const revision = createHash('sha256').update(bytes)
  let remaining = (classic ? 40 : 8) * MB
  for (const name of names) {
    const data = await read(name, remaining)
    remaining -= data.length
    if (m.files[name] && hash(data) !== m.files[name]) throw Error(name + ' 校验失败')
    files.set(name, data)
    revision.update(hash(data))
  }
  const info: PluginInfo = { ...meta.parse(JSON.parse(bytes.toString())), sha256 }
  return {
    info,
    files,
    verified,
    revision: revision.digest('hex'),
    scripts: m.scripts.map((f) => files.get(f)!.toString()),
    styles: m.styles.map((f) => files.get(f)!.toString()),
  }
}
export type Package = Awaited<ReturnType<typeof loadPackage>>
