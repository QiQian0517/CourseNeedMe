import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, promises as fs } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type { Acceleration, TranscribeLanguage, TranscribeModelId } from '../../shared/types'
import type { Recognizer } from './recognizer'

type Device = Exclude<Acceleration, 'auto' | 'cpu'>
const devices: Device[] =
  process.platform === 'win32'
    ? ['directml', 'cuda']
    : process.platform === 'darwin'
      ? ['coreml']
      : process.platform === 'linux'
        ? ['cuda']
        : []
const wheels = { directml: 'onnxruntime-directml', cuda: 'onnxruntime-gpu', coreml: 'onnxruntime' }
const python = process.platform === 'win32' ? 'python.exe' : 'python3'
const options = { windowsHide: true }
const script = () => {
  const installed = join(process.resourcesPath || '', 'asr_gpu.py')
  return process.versions.electron && !process.defaultApp
    ? installed
    : join(process.cwd(), 'src/main/transcribe/asr_gpu.py')
}

export class AccelerationManager {
  mode: Acceleration = 'auto'
  status = ''
  private installer?: ChildProcessWithoutNullStreams
  private installing = false
  private closed = false
  constructor(
    private root: string,
    private emit: () => void,
  ) {}
  private dir(id: Device) {
    return join(this.root, this.folder(id))
  }
  private folder(id: Device) {
    return id + '-1.22.0'
  }
  private ready(id: Device) {
    return existsSync(join(this.dir(id), 'ready'))
  }
  state() {
    return {
      mode: this.mode,
      devices,
      installed: devices.filter((id) => this.ready(id)),
      installing: this.installing,
      status: this.status,
    }
  }
  private report(message: string) {
    this.status = message
    this.emit()
  }
  select(mode: string) {
    if (mode !== 'auto' && mode !== 'cpu' && !devices.includes(mode as Device)) throw Error('当前系统不支持该后端')
    this.mode = mode as Acceleration
    this.report('')
  }
  close() {
    this.closed = true
    this.installer?.kill()
  }
  async remove(id: Device) {
    if (!devices.includes(id) || this.installing || this.closed) throw Error('当前不能删除此运行库')
    this.installing = true
    try {
      this.report('正在删除加速运行库…')
      const dir = this.dir(id)
      const marker = join(dir, 'ready')
      if ((await fs.lstat(this.root)).isSymbolicLink() || (await fs.lstat(dir)).isSymbolicLink() ||
          (await fs.realpath(dir)) !== join(await fs.realpath(this.root), this.folder(id)) ||
          !(await fs.lstat(marker)).isFile() || (await fs.readFile(marker, 'utf8')) !== id)
        throw Error('运行库目录异常，已取消删除')
      await fs.rm(dir, { recursive: true, maxRetries: 6, retryDelay: 150 })
      if (this.mode === id) this.mode = 'auto'
      this.status = ''
    } catch (err) {
      this.status = '删除失败，请检查运行库目录或文件占用'
      throw err
    } finally {
      this.installing = false
      this.emit()
    }
  }
  async install(id: Device) {
    if (!devices.includes(id) || this.installing || this.closed) throw Error('当前不能安装此运行库')
    if (this.ready(id)) return
    this.installing = true
    let temp = ''
    try {
      this.report('准备安装，请稍候…')
      await fs.mkdir(this.root, { recursive: true })
      temp = await fs.mkdtemp(join(this.root, '.install-'))
      const run = (args: string[]) =>
        new Promise<void>((resolve, reject) => {
          if (this.closed) return reject(Error('已取消'))
          const child = (this.installer = spawn(python, ['-I', ...args], { ...options, cwd: temp, timeout: 900000 }))
          child.stdin.end()
          child.stderr.resume()
          createInterface({ input: child.stdout }).on('line', (line) => {
            const pkg = /(?:Downloading|Using cached|Collecting) ([a-zA-Z0-9_-]+)/.exec(line)?.[1]
            if (pkg) this.report('正在准备 ' + pkg.slice(0, 40))
            if (line.includes('Installing collected')) this.report('正在安装运行库…')
          })
          child.once('error', () => reject(Error('未找到 Python，请安装 Python 3.10–3.12 并加入 PATH')))
          child.once('close', (code) =>
            code === 0 ? resolve() : reject(Error('运行库安装失败，请检查 Python 版本、pip、网络和磁盘空间')),
          )
        })
      await run([
        '-m',
        'pip',
        '--isolated',
        'install',
        '--disable-pip-version-check',
        '--only-binary=:all:',
        '--no-deps',
        '--target',
        temp,
        '--index-url',
        'https://pypi.org/simple',
        wheels[id] + '==1.22.0',
        'numpy==1.26.4',
        'kaldi-native-fbank==1.22.3',
      ])
      this.report('正在校验运行库…')
      await run([
        '-S',
        '-c',
        'import sys;sys.path.insert(0,sys.argv[1]);import numpy,onnxruntime,kaldi_native_fbank',
        temp,
      ])
      await fs.writeFile(join(temp, 'ready'), id)
      await fs.rename(temp, this.dir(id))
      temp = ''
      this.report('运行库已安装，首次转写时验证硬件')
    } catch (error) {
      this.report(error instanceof Error ? error.message : '安装失败')
      throw error
    } finally {
      this.installer = undefined
      this.installing = false
      if (temp) await fs.rm(temp, { recursive: true, force: true }).catch(() => {})
      this.emit()
    }
  }

  async create(
    model: TranscribeModelId,
    folder: string,
    language: TranscribeLanguage,
    cpu: () => Promise<Recognizer>,
  ): Promise<Recognizer> {
    const candidates = devices.filter((id) => (this.mode === 'auto' || this.mode === id) && this.ready(id))
    if (!candidates.length) {
      this.report(this.mode === 'cpu' ? 'CPU' : 'CPU · 未安装所选硬件运行库')
      return cpu()
    }
    let worker: ReturnType<typeof startWorker> | undefined
    let fallback: Recognizer | undefined
    let disposed = false
    const manager = this
    return {
      model,
      language,
      dispose() {
        disposed = true
        worker?.stop()
      },
      async recognize(samples) {
        while (!disposed && !manager.closed) {
          if (!worker) {
            const device = candidates.shift()
            if (!device) {
              if (fallback) return fallback.recognize(samples)
              manager.report('硬件不可用或推理失败，已改用 CPU 重试')
              fallback ??= await cpu()
              if (disposed) throw Error('转写已停止')
              return fallback.recognize(samples)
            }
            manager.report('正在验证 ' + device + '…')
            try {
              worker = startWorker(manager.dir(device), device, model, folder, language)
            } catch {
              continue
            }
          }
          try {
            const text = await worker.decode(samples)
            const label = worker.device === 'directml' ? 'DirectML' : worker.device === 'coreml' ? 'Core ML' : 'CUDA'
            const status = label + (model === 'sensevoice' ? ' · 混合推理' : ' · 编码加速，CPU 解码')
            if (manager.status !== status) manager.report(status)
            return text
          } catch {
            worker.stop()
            worker = undefined
          }
        }
        throw Error('转写已停止')
      },
    }
  }
}

function startWorker(dir: string, device: Device, model: string, folder: string, lang: string) {
  const child = spawn(python, ['-I', '-S', '-u', script(), dir, device, model, folder, lang], { ...options, cwd: dir })
  let pending: { resolve: (text: string) => void; reject: (e: Error) => void } | undefined
  let ended = false
  let timer: NodeJS.Timeout | undefined
  const stop = () => {
    if (ended) return
    ended = true
    clearTimeout(timer)
    pending?.reject(Error('GPU worker stopped'))
    pending = undefined
    child.kill()
  }
  child.on('error', stop).on('exit', stop)
  child.stdin.on('error', stop)
  child.stderr.resume()
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (!line.startsWith('{') || !pending) return
    try {
      const r = JSON.parse(line)
      if (r.provider !== device || !(r.nodes > 0) || typeof r.text !== 'string') return stop()
      clearTimeout(timer)
      pending.resolve(r.text)
      pending = undefined
    } catch {
      stop()
    }
  })
  return {
    device,
    stop,
    decode(samples: Float32Array) {
      return new Promise<string>((resolve, reject) => {
        if (ended || pending) return reject(Error('GPU worker unavailable'))
        pending = { resolve, reject }
        timer = setTimeout(stop, 120000)
        const header = Buffer.alloc(4)
        header.writeUInt32LE(samples.byteLength)
        child.stdin.write(header)
        child.stdin.write(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength))
      })
    },
  }
}
