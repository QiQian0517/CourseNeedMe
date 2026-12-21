import { app } from 'electron'
import { decoderFile } from './decoder'
import { execFile, spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { delimiter, join } from 'node:path'
import type { FfmpegInfo } from '../../shared/types'

function executableName(): string {
  return process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

function findOnPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    const trimmed = dir.replace(/^"|"$/g, '')
    const candidate = join(trimmed, name)
    if (trimmed && isFile(candidate)) return candidate
  }
  return null
}

/** 按优先级查找 ffmpeg：设置中的路径 → 环境变量 FFMPEG_PATH → PATH。 */
export function locateFfmpeg(configured: string): { path: string; source: 'setting' | 'env' | 'path' } | null {
  const name = executableName()
  const setting = configured.trim()
  if (setting) {
    const candidates = [setting, join(setting, name)]
    if (process.platform === 'win32') {
      candidates.push(setting.toLowerCase().endsWith('.exe') ? setting : `${setting}.exe`)
    }
    const found = candidates.find(isFile)
    if (found) return { path: found, source: 'setting' }
  }
  if (process.env.FFMPEG_PATH && isFile(process.env.FFMPEG_PATH)) {
    return { path: process.env.FFMPEG_PATH, source: 'env' }
  }
  const onPath = findOnPath(name)
  return onPath ? { path: onPath, source: 'path' } : null
}

let bundled: string | null | undefined

/** 用户单独下载的转写解码器。开发环境也支持 ffmpeg-static。 */
export function locateBundledFfmpeg(): string | null {
  const included = join(process.resourcesPath, 'decoder', executableName())
  if (app.isPackaged && isFile(included)) return included
  const installed = decoderFile()
  if (isFile(installed)) return installed
  if (app.isPackaged) return null
  if (bundled !== undefined) return bundled
  bundled = null
  try {
    const path: unknown = createRequire(join(__dirname, 'index.js'))('ffmpeg-static')
    if (typeof path === 'string' && isFile(path)) bundled = path
  } catch {
    // 包不存在或者平台不支持：只是没有自带的这一份。
  }
  return bundled
}

/**
 * 转写功能解码音频用的 ffmpeg。比下载器多一个来源：用户没有自己装时，用转写专用的那一份。
 * 下载器不走这里，它的行为保持原样（有没有 ffmpeg 由用户的设置和环境决定）。
 */
export function locateDecoder(configured: string): { path: string; source: 'setting' | 'env' | 'path' | 'bundled' } | null {
  const included = join(process.resourcesPath, 'decoder', executableName())
  if (!configured.trim() && app.isPackaged && isFile(included)) return { path: included, source: 'bundled' }
  const own = locateFfmpeg(configured)
  if (own) return own
  const path = locateBundledFfmpeg()
  return path ? { path, source: 'bundled' } : null
}

export async function detectFfmpeg(configured: string): Promise<FfmpegInfo> {
  const found = locateFfmpeg(configured)
  if (!found) return { path: null, source: null, version: null }
  return { ...found, version: await probeVersion(found.path) }
}

/** 转写功能解码用的 ffmpeg 的说明（路径、来源、版本）；找不到时为 null。 */
export async function decoderInfo(
  configured: string
): Promise<(ReturnType<typeof locateDecoder> & { version: string | null }) | null> {
  const found = locateDecoder(configured)
  if (!found) return null
  return { ...found, version: await probeVersion(found.path) }
}

const VERSION_SOURCES: Record<string, string> = { setting: '来自设置', env: '来自环境变量', path: '来自 PATH', bundled: '转写专用' }

/** 把 decoderInfo 的结果写成一句话，例如「ffmpeg 6.1.1（应用自带）」。 */
export function describeDecoder(info: Awaited<ReturnType<typeof decoderInfo>>): string | null {
  if (!info) return null
  if (info.path === join(process.resourcesPath, 'decoder', executableName())) return `FFmpeg ${info.version ?? ''}（应用内置）`
  return `ffmpeg${info.version ? ` ${info.version}` : ''}（${VERSION_SOURCES[info.source] ?? info.source}）`
}

function probeVersion(path: string): Promise<string | null> {
  return new Promise<string | null>((resolve) => {
    execFile(path, ['-version'], { windowsHide: true, timeout: 8000 }, (err, stdout) => {
      if (err) return resolve(null)
      // 只取版本号：一些发行版会在后面带上一长串构建名。
      resolve(/^ffmpeg version (\d+(?:\.\d+)*)/.exec(String(stdout))?.[1] ?? 'unknown')
    })
  })
}

export interface FfmpegHandle {
  kill: () => void
}

/** 运行 ffmpeg；失败时用 stderr 的末尾作为错误信息。 */
export function runFfmpeg(bin: string, args: string[], onSpawn: (handle: FfmpegHandle) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-y', ...args], {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe']
    })
    let stderr = ''
    let killed = false
    proc.stderr?.on('data', (data: Buffer) => {
      stderr = (stderr + data.toString('utf8')).slice(-2000)
    })
    proc.once('error', (err) => reject(new Error(`无法启动 ffmpeg：${err.message}`)))
    proc.once('close', (code) => {
      if (killed) reject(new Error('ffmpeg 已被终止'))
      else if (code !== 0) reject(new Error(stderr.trim() || `ffmpeg 退出码 ${code}`))
      else resolve()
    })
    onSpawn({
      kill: () => {
        killed = true
        proc.kill()
      }
    })
  })
}
