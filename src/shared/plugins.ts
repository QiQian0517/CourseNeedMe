import type { Mode, Risk } from './permissions'

export interface PluginPin {
  id: string
  version: string
  url: string
  sha256: string
}
export interface PluginDescription {
  id: string
  name: string
  description: string
  author: string
  keywords: string[]
}
export interface CatalogItem extends PluginDescription {
  versions: Omit<PluginPin, 'id'>[]
}
export interface Registry {
  name: string
  plugins: CatalogItem[]
  url: string
}
export interface PluginPermission {
  key: string
  label: string
  description: string
  risk: Risk
  modes: Mode[]
}
export interface PluginPermissionGroup {
  id: string
  name: string
  permissions: PluginPermission[]
}
export interface PluginLearningRef {
  memory: string[]
  skills: string[]
}
export interface PluginLearningMemoryEntry {
  file: string
  id: string
  title: string
  category: string
  type: string
  tags: string[]
  aliases?: string[]
  when?: string
  avoid?: string
  scope?: string
  favorite?: boolean
  verified?: boolean
  body: string
  hash: string
}
export interface PluginLearningSkillEntry {
  file: string
  id: string
  skillName: string
  header: string
  when: string
  title: string
  body: string
  hash: string
}
export interface PluginLearningPack {
  id: string
  name: string
  revision: string
  enabled: boolean
  memory: PluginLearningMemoryEntry[]
  skills: PluginLearningSkillEntry[]
}
export interface PluginInfo extends PluginDescription {
  matches: string[]
  sha256: string
  version: string
  dependencies: PluginPin[]
  automation?: { mouseCurves?: string; autoApprove?: string }
  learning?: PluginLearningRef
  permissions: PluginPermission[]
  prompts: string[]
}
export interface PluginFeatures {
  mouseCurves: boolean
  autoApprove: boolean
}
export interface InstalledPlugin extends PluginInfo {
  official: boolean
  enabled: boolean
  features: PluginFeatures
  revision: string
  folder: string
  registry?: string
}
export interface PluginState {
  items: InstalledPlugin[]
  errors: string[]
  libraries: { name: string; url: string }[]
}
export function compareVersions(a: string, b: string) {
  const right = b.split('.')
  for (const [i, left] of a.split('.').entries()) {
    if (left !== right[i]) return left.length - right[i].length || (left > right[i] ? 1 : -1)
  }
  return 0
}

export interface PluginChoice {
  registry?: string
  version?: string
  sha256?: string
  replace?: string
}
