/**
 * 本地识别引擎的封装（sherpa-onnx，在本机运行，不需要联网）。
 *
 * 引擎是原生模块，用 createRequire 在运行时加载：装不上或者平台不支持时只是转写功能不可用，
 * 不影响应用启动。识别计算在引擎自己的线程里进行，等待结果时主进程不会被卡住。
 * 同一时间只保留一个模型的识别器在内存里，换模型时再重新加载。
 */
import { createRequire } from 'node:module'
import { cpus } from 'node:os'
import { join } from 'node:path'
import type { TranscribeLanguage, TranscribeModelId } from '../../shared/types'
import { log } from '../log'
import { specOf } from './models'

/** 只声明用得到的部分：sherpa-onnx-node 自带的是 JSDoc 类型说明。 */
interface OfflineStream {
  acceptWaveform(input: { samples: Float32Array; sampleRate: number }): void
}

interface OfflineRecognizer {
  createStream(): OfflineStream
  decodeAsync(stream: OfflineStream): Promise<{ text?: string }>
}

interface SherpaAddon {
  OfflineRecognizer: { createAsync(config: Record<string, unknown>): Promise<OfflineRecognizer> }
}

export interface Recognizer {
  dispose?(): void
  readonly model: TranscribeModelId
  readonly language: TranscribeLanguage
  /** 识别一小段音频（16 kHz 单声道），返回识别出的文字。 */
  recognize(samples: Float32Array): Promise<string>
}

/** 引擎能不能在这台机器上加载。 */
export function engineAvailable(): boolean {
  try {
    return typeof loadAddon().OfflineRecognizer.createAsync === 'function'
  } catch (err) {
    log.warn('transcribe', `识别引擎加载失败：${err instanceof Error ? err.message : String(err)}`)
    return false
  }
}

function loadAddon(): SherpaAddon {
  // 主进程的产物是 CommonJS，__dirname 指向 out/main，从这里往上能找到 node_modules。
  const addon: SherpaAddon = createRequire(join(__dirname, 'index.js'))('sherpa-onnx-node')
  return addon
}

function threadCount(model: TranscribeModelId): number {
  // SenseVoice 模型小，线程多了反而因为调度开销变慢；Whisper 大一些，多用几个线程。
  if (model === 'sensevoice') return Math.min(4, cpus().length)
  return Math.max(2, Math.min(8, Math.floor(cpus().length / 2)))
}

export async function createRecognizer(model: TranscribeModelId, modelDir: string, language: TranscribeLanguage): Promise<Recognizer> {
  const spec = specOf(model)
  if (!spec) throw new Error(`未知的识别模型：${model}`)
  const started = Date.now()
  let recognizerConfig: Record<string, unknown>
  if (model === 'sensevoice') {
    recognizerConfig = { senseVoice: { model: join(modelDir, 'model.int8.onnx'), useInverseTextNormalization: 1 } }
  } else {
    const prefix = model === 'whisper-large-v3' ? 'large-v3' : model.replace('whisper-', '')
    recognizerConfig = {
      whisper: {
        encoder: join(modelDir, `${prefix}-encoder.int8.onnx`),
        decoder: join(modelDir, `${prefix}-decoder.int8.onnx`),
        // 只能是具体的语言：传 auto 会让引擎直接终止整个进程。
        language,
        task: 'transcribe'
      }
    }
  }
  const tokens = spec.files.find((file) => file.name.endsWith('tokens.txt'))
  const handle = await loadAddon().OfflineRecognizer.createAsync({
    modelConfig: { ...recognizerConfig, tokens: join(modelDir, tokens?.name ?? 'tokens.txt'), numThreads: threadCount(model), provider: 'cpu', debug: 0 }
  })
  log.info('transcribe', `识别模型 ${model} 已加载，用时 ${Date.now() - started} ms，${threadCount(model)} 线程`)
  return {
    model,
    language,
    async recognize(samples) {
      const stream = handle.createStream()
      stream.acceptWaveform({ samples, sampleRate: 16000 })
      const result = await handle.decodeAsync(stream)
      return (result.text ?? '').trim()
    }
  }
}
