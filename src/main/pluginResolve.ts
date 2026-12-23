import type { PluginPin, Registry } from '../shared/plugins'
import type { Package } from './pluginPackage'

export function checkHistory(previous: Registry | undefined, next: Registry) {
  for (const old of previous?.plugins ?? []) {
    const versions = next.plugins.find((p) => p.id === old.id)?.versions
    if (
      !versions ||
      old.versions.some((v, i) => {
        const other = versions[i]
        return !other || other.version !== v.version || other.url !== v.url || other.sha256 !== v.sha256
      })
    )
      throw Error(old.id + ' 的历史版本被移除或修改，请保留原记录并追加更高版本')
  }
}
export function satisfies(pkg: Package, pin: PluginPin) {
  return (
    pkg.verified &&
    pkg.info.version === pin.version &&
    pkg.info.sha256 === pin.sha256 &&
    pkg.info.id === pin.id
  )
}

// Resolve all exact pins and check conflicts before touching the installed directories.
export async function resolvePackages(
  root: Package,
  installed: ReadonlyMap<string, Package>,
  fetch: (pin: PluginPin) => Promise<Package>,
) {
  const resolved = new Map<string, Package>(),
    visiting = new Set<string>()
  let total = 0
  async function visit(pkg: Package) {
    const id = pkg.info.id
    if (visiting.has(id)) throw Error('循环依赖：' + [...visiting, id].join(' → '))
    visiting.add(id)
    for (const data of pkg.files.values()) total += data.length
    if (total > 256 * 1024 * 1024) throw Error('本次插件与依赖合计超过 256 MiB，请分批安装')
    for (const pin of pkg.info.dependencies) {
      if (visiting.has(pin.id)) throw Error('循环依赖：' + [...visiting, pin.id].join(' → '))
      const existing = resolved.get(pin.id) ?? installed.get(pin.id)
      if (existing && !satisfies(existing, pin))
        throw Error(
          id +
            ' 要求 ' +
            pin.id +
            ' ' +
            pin.version +
            '，现有 ' +
            existing.info.version +
            ' 版本或校验值冲突，未改动已安装插件',
        )
      if (!resolved.has(pin.id)) {
        const child = existing ?? (await fetch(pin))
        if (!satisfies(child, pin)) throw Error(pin.id + ' 依赖版本或摘要不匹配')
        await visit(child)
      }
    }
    visiting.delete(id)
    resolved.set(id, pkg)
  }
  await visit(root)
  return resolved
}
