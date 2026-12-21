import { net, session, type ClientRequest, type IncomingMessage, type Session } from 'electron'
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib'
import type { Readable } from 'node:stream'

export type Headers = Record<string, string | string[]>

export class HttpError extends Error {
  constructor(
    message: string,
    readonly code = 'HTTP_ERROR',
    readonly status?: number,
    /** 瞬时性故障（断线、超时等），重试或续传有意义。 */
    readonly retriable = false
  ) {
    super(message)
    this.name = 'HttpError'
  }
}

const ERROR_TEXT: Record<string, string> = {
  ERR_NAME_NOT_RESOLVED: '域名解析失败，请检查网址或网络',
  ERR_NAME_RESOLUTION_FAILED: '域名解析失败，请检查网址或网络',
  ERR_CONNECTION_REFUSED: '服务器拒绝连接',
  ERR_CONNECTION_RESET: '连接被重置',
  ERR_CONNECTION_CLOSED: '连接被服务器关闭',
  ERR_CONNECTION_TIMED_OUT: '连接超时',
  ERR_TIMED_OUT: '连接超时',
  ERR_INTERNET_DISCONNECTED: '网络已断开',
  ERR_ADDRESS_UNREACHABLE: '网络不可达',
  ERR_NETWORK_CHANGED: '网络已切换',
  ERR_PROXY_CONNECTION_FAILED: '无法连接代理服务器',
  ERR_CERT_DATE_INVALID: '证书已过期或尚未生效',
  ERR_CERT_AUTHORITY_INVALID: '证书由未知机构签发',
  ERR_CERT_COMMON_NAME_INVALID: '证书与站点不匹配',
  ERR_SSL_PROTOCOL_ERROR: 'SSL 协议错误',
  ERR_ABORTED: '请求已中止',
  ERR_INVALID_URL: '无效的网址',
  ERR_UNKNOWN_URL_SCHEME: '不支持的网址协议',
  ERR_HTTP2_PROTOCOL_ERROR: 'HTTP/2 协议错误',
  ERR_QUIC_PROTOCOL_ERROR: 'HTTP/3 协议错误',
  ERR_CONTENT_LENGTH_MISMATCH: '连接中断，数据不完整',
  ERR_INSUFFICIENT_RESOURCES: '系统资源不足',
  ERR_FILE_TOO_LARGE: '文件过大',
  ERR_BLOCKED_BY_CLIENT: '请求被拦截',
  ERR_INVALID_AUTH_CREDENTIALS: '需要登录凭证',
  ERR_INVALID_RESPONSE: '服务器返回了无效响应',
  ERR_EMPTY_RESPONSE: '服务器返回了空响应'
}

/** Chromium 的 net::ERR_xxx → 可读的中文说明。 */
export function describeError(err: unknown): string {
  if (err instanceof HttpError) return err.message
  if (err instanceof Error) {
    const m = /net::([A-Z0-9_]+)/.exec(err.message)
    if (m) return `${ERROR_TEXT[m[1]] ?? '网络请求失败'}（${m[1]}）`
    return err.message
  }
  return String(err)
}

export function toHttpError(err: unknown): HttpError {
  if (err instanceof HttpError) return err
  if (err instanceof Error) {
    const m = /net::([A-Z0-9_]+)/.exec(err.message)
    if (m) return new HttpError(describeError(err), m[1], undefined, true)
    return new HttpError(err.message)
  }
  return new HttpError(String(err))
}

/**
 * 服务器以「没有权限 / 地址已失效」类状态码拒绝了这个地址。
 * 带时效签名的播放地址过期后就是这样，重新向页面要一个新地址即可恢复。
 */
export function isRefused(err: unknown): boolean {
  const status = err instanceof HttpError ? err.status : undefined
  return status === 401 || status === 403 || status === 410
}

/** 给用户看的 HTTP 状态码说明；被拒绝时顺带说出最可能的原因。 */
export function describeHttpStatus(status: number): string {
  return status === 401 || status === 403 || status === 410
    ? `服务器拒绝提供该地址（HTTP ${status}），地址可能已过期`
    : `服务器返回 HTTP ${status}`
}

export function headerValue(headers: Headers, name: string): string | null {
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase())
  if (!key) return null
  const value = headers[key]
  return Array.isArray(value) ? value.join(', ') : value
}

export function contentTypeOf(headers: Headers): string {
  return (headerValue(headers, 'content-type') ?? '').split(';')[0].trim().toLowerCase()
}

export interface OpenedResponse {
  status: number
  headers: Headers
  body: IncomingMessage
  /** 跟随重定向之后的最终地址 */
  url: string
  request: ClientRequest
}

export interface RequestOptions {
  method?: string
  headers?: Record<string, string>
  referer?: string | null
  /** 等待响应头的最长时间 */
  timeoutMs?: number
  /** 等待响应体下一次数据的最长时间，0 表示不限制 */
  idleTimeoutMs?: number
  maxBytes?: number
  onData?: (bytes: number) => void
  /** 每收到一块数据都会询问；返回原因字符串时中止请求 */
  shouldStop?: () => string | null
}

export interface BodyResult {
  status: number
  headers: Headers
  url: string
  buffer: Buffer
}

/** Electron 的类型定义里 IncomingMessage 没有 destroy，运行时它是 Node 可读流，可以直接销毁。 */
function discardBody(body: IncomingMessage): void {
  ;(body as unknown as Readable).destroy?.()
}

function stripFragment(url: string): string {
  try {
    const u = new URL(url)
    u.hash = ''
    u.username = ''
    u.password = ''
    return u.href
  } catch {
    return url
  }
}

function decodeBody(buffer: Buffer, encoding: string): Buffer {
  try {
    if (encoding === 'gzip' || encoding === 'x-gzip') return gunzipSync(buffer)
    if (encoding === 'deflate') return inflateSync(buffer)
    if (encoding === 'br') return brotliDecompressSync(buffer)
  } catch {
    /* 解压失败时按原始内容处理 */
  }
  return buffer
}

type OnceResult =
  | { kind: 'response'; status: number; headers: Headers; body: IncomingMessage; request: ClientRequest }
  | { kind: 'redirect'; status: number; location: string }

const MAX_REDIRECTS = 10

/**
 * 下载专用的 HTTP 客户端。
 *
 * 走一个独立的内存会话：Cookie 由浏览器会话显式带过去；Referer 不能直接设在请求头上
 * （Chromium 会拦截跨源的 Referer），所以先放进 X-VD-Referer，再由该会话的
 * onBeforeSendHeaders 改写成真正的 Referer。因为会话里只有本模块发出的请求，
 * 这个监听器不会拖慢网页自身的加载。
 */
export class HttpService {
  readonly session: Session
  readonly userAgent: string

  constructor(readonly browserSession: Session, partition = 'vd-downloads') {
    this.session = session.fromPartition(partition)
    this.userAgent = browserSession.getUserAgent().replace(/\s*Electron\/[\d.]+/i, '')
    this.session.webRequest.onBeforeSendHeaders((details, callback) => {
      try {
        const headers: Record<string, string> = { ...details.requestHeaders }
        const marker = Object.keys(headers).find((k) => k.toLowerCase() === 'x-vd-referer')
        if (marker) {
          headers.Referer = headers[marker]
          delete headers[marker]
        }
        callback({ requestHeaders: headers })
      } catch {
        callback({})
      }
    })
  }

  private async cookieHeader(url: string): Promise<string | null> {
    try {
      const cookies = await this.browserSession.cookies.get({ url })
      if (!cookies.length) return null
      return cookies.map((c) => `${c.name}=${c.value}`).join('; ')
    } catch {
      return null
    }
  }

  private async buildHeaders(url: string, referer: string | null | undefined): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      'User-Agent': this.userAgent,
      Accept: '*/*',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
    }
    const cookie = await this.cookieHeader(url)
    if (cookie) headers.Cookie = cookie
    if (referer) headers['X-VD-Referer'] = stripFragment(referer)
    return headers
  }

  private once(url: string, method: string, headers: Record<string, string>, timeoutMs: number): Promise<OnceResult> {
    return new Promise<OnceResult>((resolve, reject) => {
      const req = net.request({
        method,
        url,
        session: this.session,
        credentials: 'omit',
        redirect: 'manual',
        headers
      })
      let settled = false
      const settle = (action: () => void): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        action()
      }
      const timer = setTimeout(() => {
        settle(() => {
          req.abort()
          reject(new HttpError('连接超时', 'ERR_TIMED_OUT', undefined, true))
        })
      }, timeoutMs)
      req.on('redirect', (status, _method, redirectUrl) => {
        settle(() => {
          req.abort()
          resolve({ kind: 'redirect', status, location: redirectUrl })
        })
      })
      req.on('response', (body) => {
        settle(() => resolve({ kind: 'response', status: body.statusCode, headers: body.headers, body, request: req }))
      })
      req.on('login', (_authInfo, callback) => callback())
      req.on('error', (err) => {
        settle(() => reject(toHttpError(err)))
      })
      req.end()
    })
  }

  /** 发起请求并手动跟随重定向，解析后调用方拿到的是最终地址对应的响应。 */
  async open(url: string, opts: RequestOptions = {}): Promise<OpenedResponse> {
    let current = url
    for (let hop = 0; ; hop++) {
      const headers = await this.buildHeaders(current, opts.referer)
      Object.assign(headers, opts.headers)
      const result = await this.once(current, opts.method ?? 'GET', headers, opts.timeoutMs ?? 30000)
      if (result.kind === 'redirect') {
        if (hop >= MAX_REDIRECTS) throw new HttpError('重定向次数过多', 'ERR_TOO_MANY_REDIRECTS')
        current = new URL(result.location, current).href
        continue
      }
      if (result.status >= 300 && result.status < 400) {
        const location = headerValue(result.headers, 'location')
        discardBody(result.body)
        if (location && hop < MAX_REDIRECTS) {
          current = new URL(location, current).href
          continue
        }
        throw new HttpError('重定向目标无效', 'ERR_TOO_MANY_REDIRECTS')
      }
      return { status: result.status, headers: result.headers, body: result.body, url: current, request: result.request }
    }
  }

  /** 发起请求并把响应体完整读入内存；非 2xx 状态会抛出 HttpError。 */
  async get(url: string, opts: RequestOptions = {}): Promise<BodyResult> {
    const res = await this.open(url, opts)
    if (res.status < 200 || res.status >= 300) {
      discardBody(res.body)
      throw new HttpError(`服务器返回 HTTP ${res.status}`, 'ERR_HTTP_STATUS', res.status)
    }
    const raw = await readAll(res, opts)
    const encoding = (headerValue(res.headers, 'content-encoding') ?? '').trim().toLowerCase()
    return { status: res.status, headers: res.headers, url: res.url, buffer: decodeBody(raw, encoding) }
  }

  async getText(url: string, opts: RequestOptions = {}): Promise<{ text: string; url: string; headers: Headers }> {
    const res = await this.get(url, opts)
    const ct = headerValue(res.headers, 'content-type') ?? ''
    const charset = /charset=([\w-]+)/i.exec(ct)?.[1]
    try {
      return { text: new TextDecoder(charset ?? 'utf-8').decode(res.buffer), url: res.url, headers: res.headers }
    } catch {
      return { text: res.buffer.toString('utf8'), url: res.url, headers: res.headers }
    }
  }
}

/**
 * 把响应体读成 Buffer。中止请求后 Electron 的响应体只会触发 close（没有 end / aborted），
 * 所以这里以「是否先收到 end」来判断连接是否完整。
 */
export function readAll(res: OpenedResponse, opts: RequestOptions = {}): Promise<Buffer> {
  const body = res.body as unknown as Readable
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let ended = false
    let failure: HttpError | null = null
    const idleMs = opts.idleTimeoutMs ?? 60000
    const idle =
      idleMs > 0
        ? setTimeout(() => {
            failure = new HttpError('读取数据超时', 'ERR_TIMED_OUT', undefined, true)
            res.request.abort()
          }, idleMs)
        : null
    const finish = (): void => {
      if (idle) clearTimeout(idle)
      if (failure) reject(failure)
      else resolve(Buffer.concat(chunks, size))
    }
    body.on('data', (chunk: Buffer) => {
      if (failure) return
      size += chunk.length
      chunks.push(chunk)
      opts.onData?.(chunk.length)
      if (idle) idle.refresh()
      const stop = opts.maxBytes && size > opts.maxBytes ? '文件超过大小限制' : opts.shouldStop?.()
      if (stop) {
        failure = new HttpError(stop, 'ERR_ABORTED')
        res.request.abort()
      }
    })
    body.on('end', () => {
      ended = true
      finish()
    })
    body.on('error', (err) => {
      if (!failure) failure = toHttpError(err)
      finish()
    })
    body.on('close', () => {
      if (!ended && !failure) failure = new HttpError('连接中断', 'ERR_INCOMPLETE', undefined, true)
      finish()
    })
  })
}
