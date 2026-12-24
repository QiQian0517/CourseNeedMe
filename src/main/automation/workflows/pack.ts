import { createHash } from 'node:crypto'
import yaml from 'js-yaml'
import type { PluginLearningMemoryEntry, PluginLearningSkillEntry } from '../../../shared/plugins'
import { parseSkill } from './skill.ts'

const types = new Set(['note', 'tip', 'pitfall', 'preference', 'experience', 'procedure'])

function digestEntry(value: object) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function stablePackId(pluginId: string, kind: 'memory' | 'workflow', file: string) {
  const hash = createHash('sha256').update(`CourseNeedMe:learning:${pluginId}:${kind}:${file}`).digest()
  hash[6] = (hash[6] & 0x0f) | 0x50
  hash[8] = (hash[8] & 0x3f) | 0x80
  const hex = hash.subarray(0, 16).toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function list(value: unknown, name: string, file: string, max: number, limit: number) {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > limit)
    throw Error(`${file} · ${name} 须为最多 ${limit} 项的字符串数组`)
  return value.map((item) => {
    if (typeof item !== 'string' || !item.trim() || item.trim().length > max)
      throw Error(`${file} · ${name} 每项须为 1–${max} 个字符`)
    return item.trim()
  })
}

export function parsePackMemory(pluginId: string, file: string, markdown: string): PluginLearningMemoryEntry {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(markdown)
  let meta: Record<string, unknown> = {}
  let body = markdown
  if (match) {
    let parsed: unknown
    try {
      parsed = yaml.load(match[1], { schema: yaml.JSON_SCHEMA })
    } catch {
      throw Error(`${file} · 记忆文件 YAML 头无效`)
    }
    if (parsed !== undefined && parsed !== null) {
      if (typeof parsed !== 'object' || Array.isArray(parsed))
        throw Error(`${file} · 记忆文件 YAML 头须为键值对`)
      meta = parsed as Record<string, unknown>
    }
    body = match[2]
  } else if (/^\uFEFF?---\r?\n/.test(markdown)) {
    throw Error(`${file} · 记忆文件 YAML 头未闭合`)
  }
  const content = body.trim()
  if (!content) throw Error(`${file} · 记忆正文不能为空`)
  if (content.length > 250000) throw Error(`${file} · 记忆正文过长`)
  const text = (key: string, max: number) => {
    const value = meta[key]
    if (value === undefined) return undefined
    if (typeof value !== 'string' || value.trim().length > max)
      throw Error(`${file} · ${key} 须为最多 ${max} 个字符的字符串`)
    return value.trim() || undefined
  }
  const flag = (key: string) => {
    const value = meta[key]
    if (value === undefined) return undefined
    if (typeof value !== 'boolean') throw Error(`${file} · ${key} 须为布尔值`)
    return value
  }
  const heading = content
    .split(/\r?\n/)
    .find((line) => line.trim())
    ?.replace(/^#+\s*/, '')
    .trim()
  const title = text('title', 160) ?? heading?.slice(0, 100) ?? file.split('/').pop()!.replace(/\.md$/i, '')
  const category = text('category', 120) ?? '未分类'
  const type = text('type', 20) ?? 'note'
  if (!types.has(type)) throw Error(`${file} · type 须为 ${[...types].join('、')}`)
  const tags = list(meta.tags, 'tags', file, 60, 30) ?? []
  const aliases = list(meta.aliases, 'aliases', file, 60, 30)
  if (aliases && new Set(aliases).size !== aliases.length) throw Error(`${file} · aliases 不能重复`)
  const when = text('when', 512)
  const avoid = text('avoid', 512)
  const scope = text('scope', 256)
  const favorite = flag('favorite')
  const verified = flag('verified')
  const data = {
    file,
    id: stablePackId(pluginId, 'memory', file),
    title,
    category,
    type,
    tags,
    ...(aliases ? { aliases } : {}),
    ...(when ? { when } : {}),
    ...(avoid ? { avoid } : {}),
    ...(scope ? { scope } : {}),
    ...(favorite !== undefined ? { favorite } : {}),
    ...(verified !== undefined ? { verified } : {}),
    body: content,
  }
  return { ...data, hash: digestEntry(data) }
}

export function parsePackSkill(pluginId: string, file: string, markdown: string): PluginLearningSkillEntry {
  const parsed = parseSkill(markdown)
  if (parsed.guide.length > 250000) throw Error(`${file} · SKILL 正文过长`)
  const data = {
    file,
    id: stablePackId(pluginId, 'workflow', file),
    skillName: parsed.skillName,
    header: parsed.header,
    when: parsed.when,
    title: parsed.skillName,
    body: parsed.guide,
  }
  return { ...data, hash: digestEntry(data) }
}
