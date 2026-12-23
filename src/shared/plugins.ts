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
export interface PluginInfo extends PluginDescription {
  matches: string[]
  sha256: string
  version: string
  dependencies: PluginPin[]
}
export interface InstalledPlugin extends PluginInfo {
  official: boolean
  enabled: boolean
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
