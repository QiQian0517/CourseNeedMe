import type { TranscribeSegment } from './types'

// 课程中常见的问法与口语表达。仅在 topic 模式展开，不上传转写。
const topics = [
  [
    '论文',
    '小论文',
    '选题',
    '题目',
    '综述',
    '代写',
    '原创',
    '独立思考',
    '新东西',
    '新意',
    '创新',
    '高分',
    '字数',
    '篇幅',
    '引用',
    '参考文献',
    '格式',
    '课程相关',
    '自己想',
    '算出来',
    '拼凑',
    'ai写',
    '人工智能'
  ],
  [
    '截止',
    '提交',
    '作业',
    '交到',
    '交给',
    '上交',
    '邮箱',
    '邮件',
    '网盘',
    '命名',
    '上传',
    '最晚',
    '之前交',
    '期限',
    'ddl',
    'deadline',
    '周内'
  ],
  [
    '期末',
    '考核',
    '考试',
    '评分',
    '成绩',
    '占比',
    '分数',
    '及格',
    '给分',
    '闭卷',
    '开卷',
    '挂科',
    '平时分',
    '复习范围',
    '考点'
  ],
  ['考勤', '签到', '点名', '出勤', '请假', '缺席', '迟到', '旷课'],
  ['推导', '公式', '证明', '求解', '定理', '演算', '计算过程'],
  ['例子', '比如', '举例', '例如', '案例', '比方说']
]
// 用本节课自身的词共现做查询扩展。过滤低频偶合、常见口头语和过宽的主题。
function relatedWords(lines: TranscribeSegment[], queries: string[], normalize: (s: string) => string) {
  const splitter = new Intl.Segmenter('zh', { granularity: 'word' })
  const stop = new Set(
    '我们 这个 那个 然后 大家 什么 所以 一个 可以 就是 怎么 哪些 没有 要求 时候 需要 如果 现在 这样 还是 今天 比较 知道 你们 这些 课程'.split(
      ' '
    )
  )
  const words = (text: string) =>
    new Set(
      [...splitter.segment(text)]
        .filter((t) => t.isWordLike && t.segment.length >= 2)
        .map((t) => normalize(t.segment))
        .filter((w) => !stop.has(w))
    )
  const seeds = words(queries.join(' '))
  if (!seeds.size || lines.length < 8) return [...seeds]
  const df = new Map<string, number>(),
    co = new Map<string, number>()
  let count = 0
  for (const line of lines) {
    const set = words(line.text)
    const hit = [...set].some((word) => seeds.has(word))
    if (hit) count++
    for (const word of set) {
      df.set(word, (df.get(word) ?? 0) + 1)
      if (hit) co.set(word, (co.get(word) ?? 0) + 1)
    }
  }
  const scores = [...co].flatMap(([word, n]) => {
    const freq = df.get(word)!
    if (n < 2 || seeds.has(word) || freq > lines.length * 0.3 || n / freq < 0.45) return []
    return [{ word, score: n / Math.sqrt(count * freq) }]
  })
  return [
    ...seeds,
    ...scores
      .sort((a, b) => b.score - a.score)
      .slice(0, 5)
      .map((s) => s.word)
  ]
}

export function searchTranscript(segments: TranscribeSegment[], a: Record<string, any>) {
  const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, '')
  const terms: string[] = [
    ...new Set<string>([a.query, ...(a.queries ?? [])].filter(Boolean).map(normalize).filter(Boolean))
  ]
  const expanded = new Set(terms)
  // 中文长问句很少和转写原文逐字一致：同时按词匹配其中的实词，短关键词仍保持精确匹配。
  const splitter = new Intl.Segmenter('zh', { granularity: 'word' })
  const stop = new Set('我们 这个 那个 然后 大家 什么 所以 一个 可以 就是 怎么 哪些 没有 要求 时候 需要 如果 现在 这样 还是 今天 比较 知道 你们 这些 课程 的 了 吗 呢 啊 吧 和 与 是 有 在 要'.split(' '))
  for (const term of terms) {
    if (!/[㐀-鿿]/.test(term) || term.length < 4) continue
    const words = [...splitter.segment(term)]
      .filter((t) => t.isWordLike && t.segment.length >= 2)
      .map((t) => normalize(t.segment))
      .filter((w) => w !== term && !stop.has(w))
    for (const word of words.slice(0, 6)) expanded.add(word)
  }
  if (a.topic)
    for (const group of topics) {
      if (group.some((word) => terms.some((q) => q.includes(word)))) for (const word of group) expanded.add(word)
    }
  const inRange = segments.filter((s) => s.end >= a.start && s.start <= (a.end ?? Infinity))
  if (a.topic && terms.length) {
    for (const word of relatedWords(inRange, terms, normalize).slice(0, 40)) expanded.add(word)
  }
  const text = inRange.map((s) => normalize(s.text))
  const spans: Array<{ start: number; end: number }> = []
  let hits = 0
  for (let i = 0; i < inRange.length; i++) {
    let last = i
    if (terms.length) {
      let hit = false
      for (const q of expanded) {
        if (text[i].includes(q)) {
          hit = true
          break
        }
        if (i + 1 < text.length && inRange[i + 1].start - inRange[i].end < 2) {
          const at = (text[i] + text[i + 1]).indexOf(q)
          if (at >= 0 && at < text[i].length) {
            hit = true
            last = i + 1
            break
          }
        }
      }
      if (!hit) continue
    }
    hits++
    const n = terms.length ? Math.max(a.context ?? 0, a.topic ? 1 : 0) : 0
    let start = i,
      end = last
    // 不跨转写空洞或长时间停顿拼接上下文。
    while (i - start < n && start > 0 && inRange[start].start - inRange[start - 1].end < 8) start--
    while (end - last < n && end + 1 < text.length && inRange[end + 1].start - inRange[end].end < 8) end++
    if (a.topic && terms.length) {
      // 避免在转折、否定和举例的中间断句。上下文不得越过用户指定的时间窗。
      while (
        start > 0 &&
        i - start < 5 &&
        inRange[start].start - inRange[start - 1].end < 3 &&
        (/^(但是|因为|所以|而且|不要|至少|然后|也就是|那|这个)/.test(text[start]) || text[start].length < 14)
      )
        start--
      while (
        end + 1 < text.length &&
        end - i < 7 &&
        inRange[end + 1].start - inRange[end].end < 3 &&
        (/^(但是|因为|所以|而且|不要|至少|然后|也就是|比如|举个|这样|如果|我觉得)/.test(text[end + 1]) ||
          text[end].length < 18)
      )
        end++
    }
    spans.push({ start, end })
  }
  // 较晚的短句可能向前扩展，最后再合并一次，避免重复返回同一条。
  const merged: Array<{ start: number; end: number }> = []
  for (const span of spans.sort((a, b) => a.start - b.start)) {
    const tail = merged.at(-1)
    if (tail && span.start <= tail.end + 1) tail.end = Math.max(tail.end, span.end)
    else merged.push(span)
  }
  const all = merged.flatMap((s) => inRange.slice(s.start, s.end + 1))
  const part = all.slice(a.offset, a.offset + a.limit)
  return {
    hits,
    total: all.length,
    part,
    next: a.offset + part.length < all.length ? a.offset + part.length : null,
    characters: part.reduce((n, s) => n + s.text.length, 0),
    source_characters: inRange.reduce((n, s) => n + s.text.length, 0)
  }
}
