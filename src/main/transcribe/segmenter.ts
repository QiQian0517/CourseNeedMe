/**
 * 把连续的音频切成适合识别的小段。
 *
 * 识别模型一次只能处理 30 秒左右，长音频必须切开，而切在停顿处最不容易切断词语。
 * 这里不依赖额外的模型，按音量判断：每 0.4 秒算一次响度，遇到 2 秒以上的停顿就切一块出来，
 * 攒满 28 秒还没有停顿就在后半段挑最安静处切；整块都很安静的（课间、长时间停顿）直接跳过。
 *
 * 只靠音量分不清「说得很轻的话」和「持续的背景噪声」，所以这里的规则一律保守：
 * 拿不准就当有人在说话。多识别一段底噪只是多花一点时间，把人说的话丢掉就找不回来了。
 */

export const SAMPLE_RATE = 16000
const BLOCK_SAMPLES = SAMPLE_RATE * 0.4
/** 攒到这个长度就必须切出一块；比模型的上限 30 秒略短 */
const MAX_BLOCKS = 70
/** 切出来的块至少这么长，只有到了音频末尾才可以更短 */
const MIN_BLOCKS = 12
/** 连续这么多个小块都安静，算一次停顿（2 秒） */
const PAUSE_BLOCKS = 5
/** 遇到停顿时，停顿之前至少要有这么多内容才切（2 秒），免得切出只有一两个词的碎块 */
const PAUSE_MIN_BLOCKS = 5
/** 末尾不足这么长的零头丢掉，避免为几个采样再识别一次 */
const TAIL_MIN_SAMPLES = SAMPLE_RATE * 0.3
/** 绝对的静音线：低于它的响度即使是数字静音的底噪也不算说话 */
const FLOOR_LEVEL = 0.0035
/** 用来估计响度参考的历史长度（块） */
const HISTORY_BLOCKS = 300
/** 至少要攒够这么多块才开始做相对判断 */
const HISTORY_MINIMUM = 50

export interface SpeechChunk {
  /** 相对音频开头的秒数 */
  start: number
  samples: Float32Array
}

function levelOf(block: Float32Array): number {
  let sum = 0
  for (let i = 0; i < block.length; i++) sum += block[i] * block[i]
  return Math.sqrt(sum / block.length)
}

/** 整个录音的响度参考。noise 为 null 表示历史还不够长，判断不了。 */
interface Reference {
  /** 噪声底：声音曾经连续停留这么长（PAUSE_BLOCKS 块）的最高响度 */
  noise: number | null
  /** 录音里比较响的那部分有多响（历史的 90 分位） */
  loud: number
}

export class SpeechSegmenter {
  /** 已攒够的完整小块 */
  private pending: Float32Array[] = []
  private pendingLevels: number[] = []
  /** 到目前为止所有小块的响度 */
  private history: number[] = []
  private rest = new Float32Array(BLOCK_SAMPLES)
  private restFill = 0
  /** 上一个数据块末尾多出来的半个采样（16 位采样可能被切在两个数据块之间） */
  private carry = 0
  private hasCarry = false
  /** 已经交出去或丢掉的采样数，用来算每块的开始时间 */
  private offset = 0

  /** 到目前为止收到的音频总秒数。 */
  get seconds(): number {
    return (this.offset + this.pending.length * BLOCK_SAMPLES + this.restFill) / SAMPLE_RATE
  }

  /** 喂入一段 16 位小端单声道 PCM，返回因此可以交出去的完整片段。 */
  push(pcm: Buffer): SpeechChunk[] {
    const out: SpeechChunk[] = []
    let i = 0
    while (i < pcm.length) {
      const low = this.hasCarry ? this.carry : pcm[i++]
      this.hasCarry = false
      if (i >= pcm.length) {
        this.carry = low
        this.hasCarry = true
        break
      }
      const raw = (pcm[i++] << 8) | low
      this.rest[this.restFill++] = (raw >= 32768 ? raw - 65536 : raw) / 32768
      if (this.restFill === BLOCK_SAMPLES) {
        this.addBlock(this.rest)
        this.rest = new Float32Array(BLOCK_SAMPLES)
        this.restFill = 0
        // 刚攒够一小块就遇到了停顿：把停顿之前的内容交出去，转写时文字能一句句出来。
        const atPause = this.cutAtPause()
        if (atPause) out.push(atPause)
      }
    }
    while (this.pending.length >= MAX_BLOCKS) {
      const chunk = this.take(MAX_BLOCKS, MIN_BLOCKS, true)
      if (chunk) out.push(chunk)
    }
    return out
  }

  /** 音频结束时调用，交出剩下的部分。 */
  flush(): SpeechChunk[] {
    const out: SpeechChunk[] = []
    if (this.restFill) {
      this.pending.push(this.rest.subarray(0, this.restFill))
      this.pendingLevels.push(levelOf(this.pending[this.pending.length - 1]))
      this.rest = new Float32Array(BLOCK_SAMPLES)
      this.restFill = 0
    }
    while (this.pending.length) {
      const remaining = this.pending.reduce((n, block) => n + block.length, 0)
      // 末尾的零头丢掉，避免为几个采样再识别一次。
      if (remaining <= TAIL_MIN_SAMPLES) break
      // 最后剩下的这一块如果没超过上限就整块交出去，不再找地方切。
      const full = this.pending.length > MAX_BLOCKS
      // take() 遇到整块安静会返回 null 并把这块丢掉，所以这里要继续而不是停。
      const chunk = this.take(full ? MAX_BLOCKS : this.pending.length, full ? MIN_BLOCKS : 0, full)
      if (chunk) out.push(chunk)
    }
    return out
  }

  private addBlock(block: Float32Array): void {
    const level = levelOf(block)
    this.pending.push(block)
    this.pendingLevels.push(level)
    this.history.push(level)
    if (this.history.length > HISTORY_BLOCKS) this.history.shift()
  }

  /**
   * 最近 PAUSE_BLOCKS 个小块都是安静的就切一块：从攒下的开头一直取到这次停顿之前。
   * 攒下的还不够长时不切，免得切出只有一两个词的碎块。
   */
  private cutAtPause(): SpeechChunk | null {
    const length = this.pending.length
    if (length < PAUSE_MIN_BLOCKS + PAUSE_BLOCKS) return null
    const line = this.quietLine(this.reference())
    for (let i = length - PAUSE_BLOCKS; i < length; i++) {
      if (this.pendingLevels[i] > line) return null
    }
    return this.take(length - PAUSE_BLOCKS, 0, false)
  }

  /**
   * 响度参考。噪声底要求声音曾经在一个很窄的响度范围里连续停留 PAUSE_BLOCKS 块，并且明显低于
   * 录音里较响的部分：背景噪声和停顿是这样；人说话时响度上下起伏，持续的响声（音乐、机器声）
   * 则和较响的部分差不多响，都不会被当成噪声底。
   */
  private reference(): Reference {
    const sorted = [...this.history].sort((a, b) => a - b)
    const loud = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9))] ?? 0
    if (this.history.length < HISTORY_MINIMUM) return { noise: null, loud }
    let noise = 0
    let runLow = Infinity
    let runLength = 0
    for (const level of this.history) {
      if (runLength && level <= runLow * 1.3 + 1e-4 && level < loud * 0.5) {
        runLow = Math.min(runLow, level)
        runLength++
      } else {
        runLow = level
        runLength = 1
      }
      if (runLength >= PAUSE_BLOCKS && runLow < loud * 0.5) noise = Math.max(noise, runLow * 1.3)
    }
    return { noise, loud }
  }

  /** 低于这个响度才算安静：噪声底的两倍以内，且不低于绝对的静音线。 */
  private quietLine(reference: Reference): number {
    return Math.max(FLOOR_LEVEL, (reference.noise ?? 0) * 2)
  }

  /**
   * 一块的首尾算不算「没在说话」。除了要贴着噪声底，还得远低于这一块自己的峰值：
   * 连续说话时声音轻了一些的部分不能被当成停顿切掉。
   */
  private isQuiet(level: number, chunkMax: number, line: number): boolean {
    if (level <= FLOOR_LEVEL) return true
    return level <= line && level < chunkMax * 0.25
  }

  /** 整块都没有人在说话：数字静音，或者贴着噪声底并且远不如录音里较响的部分。 */
  private isAllQuiet(levels: number[], reference: Reference): boolean {
    let max = 0
    for (const level of levels) if (level > max) max = level
    if (max <= FLOOR_LEVEL) return true
    if (reference.noise == null) return false
    return max <= this.quietLine(reference) && max < reference.loud * 0.2
  }

  /**
   * 从攒下的音频开头取一块：最多 maxBlocks 个小块；search 为真时在允许的范围里挑最安静处之前切开。
   * 去掉首尾的静音，整块都安静就返回 null。
   */
  private take(maxBlocks: number, minBlocks: number, search: boolean): SpeechChunk | null {
    const limit = Math.min(maxBlocks, this.pending.length)
    if (!limit) return null
    let end = limit
    const from = Math.min(limit - 1, Math.max(minBlocks, Math.floor(limit * 0.5)))
    if (search && from < limit - 1) {
      let quietest = Infinity
      for (let i = from; i < limit; i++) {
        if (this.pendingLevels[i] < quietest) {
          quietest = this.pendingLevels[i]
          end = i
        }
      }
    }
    const startSample = this.offset
    const blocks = this.pending.splice(0, end)
    const levels = this.pendingLevels.splice(0, end)
    this.offset += end * BLOCK_SAMPLES
    // 判断这一块时不能把它自己算进历史，否则一段很轻的声音会把自己的噪声底拉低。
    const reference = this.referenceWithout(levels)
    if (this.isAllQuiet(levels, reference)) return null
    let first = 0
    let last = end - 1
    let chunkMax = 0
    for (const level of levels) if (level > chunkMax) chunkMax = level
    const line = this.quietLine(reference)
    while (first < last && this.isQuiet(levels[first], chunkMax, line)) first++
    while (last > first && this.isQuiet(levels[last], chunkMax, line)) last--
    const kept = blocks.slice(first, last + 1)
    const samples = new Float32Array(kept.reduce((n, block) => n + block.length, 0))
    let at = 0
    for (const block of kept) {
      samples.set(block, at)
      at += block.length
    }
    return { start: (startSample + first * BLOCK_SAMPLES) / SAMPLE_RATE, samples }
  }

  /** 不把刚取出的这一块算在内的响度参考：这一块自己如果很轻，不能让它把自己的噪声底拉低。 */
  private referenceWithout(current: number[]): Reference {
    const earlier = this.history.slice(0, this.history.length - current.length)
    const saved = this.history
    this.history = earlier
    try {
      return this.reference()
    } finally {
      this.history = saved
    }
  }
}

/** 一段音频的秒数。 */
export function chunkSeconds(chunk: SpeechChunk): number {
  return chunk.samples.length / SAMPLE_RATE
}
