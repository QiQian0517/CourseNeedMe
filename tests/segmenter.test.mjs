// 语音分段器的单元测试：node --experimental-strip-types tests/segmenter.test.mjs
// 用合成音频（正弦波当说话，零值或白噪声当安静）验证切分位置、时长和静音处理。
// 路径里有中文，必须用编码过的 URL 导入。

const { SpeechSegmenter, SAMPLE_RATE } = await import(new URL('../src/main/transcribe/segmenter.ts', import.meta.url).href)
const sr = SAMPLE_RATE
let failed = 0

/** 固定种子的伪随机数，让带噪声的用例每次结果一样。 */
let seed = 12345
function random() {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff
  return seed / 0x7fffffff
}

/** seconds 秒的音频：amp 是正弦波的幅度（0 表示静音），noise 是白噪声的幅度。 */
function pcm(seconds, amp, noise = 0) {
  const count = Math.round(seconds * sr)
  const out = Buffer.alloc(count * 2)
  for (let i = 0; i < count; i++) {
    const jitter = noise ? (random() * 2 - 1) * noise : 0
    const value = amp * Math.sin(i / 8) + jitter
    out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, value)) * 32000), i * 2)
  }
  return out
}

/** 把几段音频依次喂给一个分段器，每段按 pieceSizes 给的字节数拆开；返回全部片段。 */
function run(parts, pieceSizes) {
  const segmenter = new SpeechSegmenter()
  const chunks = []
  let piece = 0
  for (const part of parts) {
    let at = 0
    while (at < part.length) {
      const size = pieceSizes ? pieceSizes[piece++ % pieceSizes.length] : 65536
      chunks.push(...segmenter.push(part.subarray(at, Math.min(part.length, at + size))))
      at += size
    }
  }
  chunks.push(...segmenter.flush())
  return { chunks, seconds: segmenter.seconds }
}

const round = (n) => Math.round(n * 10) / 10
const describe = (chunks) => chunks.map((chunk) => `${round(chunk.start)}+${round(chunk.samples.length / sr)}`).join(' ')
const covered = (chunks) => chunks.reduce((n, chunk) => n + chunk.samples.length, 0) / sr
/** 每个片段的起点是否与给定的时刻相差不到半块（0.2 秒多一点）。 */
const startsNear = (chunks, expected) => chunks.length === expected.length && chunks.every((chunk, i) => Math.abs(chunk.start - expected[i]) < 0.45)
const lengthsNear = (chunks, seconds) => chunks.every((chunk) => Math.abs(chunk.samples.length / sr - seconds) < 1)

function check(name, ok, detail = '') {
  if (!ok) failed++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

let result = run([pcm(100, 0)])
check('纯静音不产生片段', result.chunks.length === 0, `${result.chunks.length} 个`)

const bursts = [pcm(10, 0.2), pcm(5, 0), pcm(10, 0.2), pcm(5, 0), pcm(10, 0.2), pcm(5, 0), pcm(10, 0.2)]
result = run(bursts)
check(
  '四段语音、中间有停顿 → 4 个片段，时间贴合语音',
  startsNear(result.chunks, [0, 15, 30, 45]) && lengthsNear(result.chunks, 10),
  `${result.chunks.length} 个：${describe(result.chunks)}`
)

result = run(bursts, [1, 3, 7, 4097, 2])
check(
  '数据在任意位置被切开（包括半个采样处），结果不变',
  startsNear(result.chunks, [0, 15, 30, 45]) && lengthsNear(result.chunks, 10),
  `${result.chunks.length} 个：${describe(result.chunks)}`
)

result = run([pcm(100, 0.2)])
check(
  '连续 100 秒有声音 → 每块 14–28 秒，一块都不丢',
  result.chunks.length >= 4 && result.chunks.every((chunk) => chunk.samples.length / sr >= 13.9 && chunk.samples.length / sr <= 28.1) && covered(result.chunks) >= 99.5,
  `${result.chunks.length} 块：${describe(result.chunks)}`
)

// 像讲课：3 秒说、0.6 秒顿，响度一轮轮差好几倍，其中有说得很轻的段落。
const speech = []
const amps = [0.05, 0.3, 0.08, 0.25, 0.06]
for (let i = 0; i < 30; i++) speech.push(pcm(3, amps[i % amps.length]), pcm(0.6, 0))
const spoken = 30 * 3
result = run([Buffer.concat(speech)])
check(
  '响度差别很大的讲话（含很轻的段落）→ 轻的部分不能被当成静音丢掉',
  covered(result.chunks) >= spoken * 0.93 && result.chunks.length >= 5,
  `保留 ${round(covered(result.chunks))} / ${spoken} 秒，${result.chunks.length} 块：${describe(result.chunks).slice(0, 100)}`)

const dialogue = []
for (let i = 0; i < 16; i++) dialogue.push(pcm(4, 0.2), pcm(2.2, 0))
result = run([Buffer.concat(dialogue)])
check(
  '每句话之间有 2 秒停顿 → 逐句切出来，而不是攒满才切',
  result.chunks.length >= 14 && result.chunks.every((chunk, i) => Math.abs(chunk.start - i * 6.2) < 0.45) && result.chunks.every((chunk) => chunk.samples.length / sr > 3.4),
  `${result.chunks.length} 块：${describe(result.chunks).slice(0, 100)}`
)

result = run([pcm(10, 0.2), pcm(0.1, 0)])
check('末尾不足 0.3 秒的零头被丢掉', result.chunks.length === 1 && Math.abs(result.chunks[0].samples.length / sr - 10) < 0.9, describe(result.chunks))

result = run([pcm(120, 0), pcm(10, 0.2)])
check(
  '开头很长的静音被跳过，后面说话的时间正确',
  result.chunks.length === 1 && Math.abs(result.chunks[0].start - 120) < 0.45 && Math.abs(result.chunks[0].samples.length / sr - 10) < 1,
  describe(result.chunks)
)

result = run([pcm(10, 0.2), pcm(60, 0), pcm(10, 0.2)])
check('说一阵、停很久、再说一阵 → 只保留说话的两段', startsNear(result.chunks, [0, 70]) && lengthsNear(result.chunks, 10), describe(result.chunks))

result = run([pcm(10, 0.15, 0.01), pcm(60, 0, 0.01), pcm(10, 0.15, 0.01)])
check(
  '有底噪的录音：只保留说话的两段，中间的底噪被跳过',
  // 噪声底要听一会儿才判断得出来，所以第一段末尾可能带上几秒底噪；中间那一长段必须被跳过。
  result.chunks.length === 2 && Math.abs(result.chunks[0].start) < 0.45 && result.chunks[0].samples.length / sr >= 9.5 && Math.abs(result.chunks[1].start - 70) < 0.45 && Math.abs(result.chunks[1].samples.length / sr - 10) < 1,
  describe(result.chunks)
)

result = run([pcm(3.2, 0.2)])
check(
  '负数采样解码正确',
  result.chunks.length === 1 && result.chunks[0].samples.some((v) => v < -0.1) && result.chunks[0].samples.some((v) => v > 0.1) && result.chunks[0].samples.every((v) => v >= -1 && v <= 1),
  describe(result.chunks)
)

result = run([pcm(0.2, 0.2)])
check('总共不到 0.3 秒的音频不产生片段', result.chunks.length === 0, `${result.chunks.length} 个`)

console.log(failed ? `\n${failed} 项失败` : '\n分段器测试全部通过')
process.exit(failed ? 1 : 0)
