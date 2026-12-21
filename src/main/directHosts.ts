import { app } from 'electron'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** 只在用户指定站点时扩展当前 Windows 手动代理的例外名单，不修改注册表。 */
export function configureDirectHosts(profile: string): string[] {
  if (process.platform !== 'win32' || process.argv.includes('--smoke')) return []
  const file = join(profile, 'direct-hosts.txt')
  if (!existsSync(file) || ['proxy-server', 'no-proxy-server', 'proxy-pac-url', 'proxy-bypass-list']
    .some(key => app.commandLine.hasSwitch(key))) return []
  try {
    const hosts = readFileSync(file, 'utf8').split(/\r?\n/).map(s => s.trim())
      .filter(s => /^(?:[a-z0-9-]+\.)+[a-z0-9-]+$/i.test(s))
    if (!hosts.length) return []
    const output = execFileSync(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'), [
      'query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
    ], { encoding: 'utf8', windowsHide: true, timeout: 1500 })
    const value = (name: string) => output.split(/\r?\n/).find(line => line.trimStart().startsWith(name + ' '))
      ?.trim().replace(/^\S+\s+REG_\w+\s*/, '') ?? ''
    const server = value('ProxyServer')
    if (Number(value('ProxyEnable')) !== 1 || !/^127\.0\.0\.1:\d+$/.test(server)) return []
    if (/AutoConfigURL\s+REG_\w+\s+\S/i.test(output)) return []
    app.commandLine.appendSwitch('proxy-server', server)
    app.commandLine.appendSwitch('proxy-bypass-list', [value('ProxyOverride'), ...hosts].filter(Boolean).join(';'))
    return hosts
  } catch {
    // 系统配置不可读取时沿用原来的 Chromium 网络设置。
    return []
  }
}
