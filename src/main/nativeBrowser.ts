import { app, shell } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Browser } from './browser'

function helperPath(): string {
  return join(app.isPackaged ? join(process.resourcesPath, 'native')
    : join(app.getAppPath(), 'native/windows/bin/Release/net48'), 'CourseNeedMe.Browser.exe')
}

export function nativeMode(): 'webview2' | 'system' {
  return process.platform === 'win32' && existsSync(helperPath()) ? 'webview2' : 'system'
}

export async function openNative(browser: Browser, tabId: number, origin: string): Promise<void> {
  const tab = browser.activeTab
  if (!tab || tab.incognito || tab.id !== tabId || tab.failedUrl || tab.wc.isDestroyed()) throw new Error('页面不可用')
  const url = new URL(tab.wc.getURL())
  if (url.protocol !== 'https:' || url.username || url.password || url.origin !== origin ||
      tab.wc.mainFrame.origin !== origin) throw new Error('仅支持当前 HTTPS 网站')
  // 不向外部浏览器传递查询令牌、片段和一次性认证参数。
  url.hash = ''
  url.search = ''
  if (nativeMode() === 'system') return shell.openExternal(url.href)
  const child = spawn(helperPath(), [], {
    stdio: ['pipe', 'ignore', 'ignore'],
    env: {
      ...process.env,
      CNM_LOCAL_PROXY: app.commandLine.getSwitchValue('proxy-server'),
      CNM_BYPASS: app.commandLine.getSwitchValue('proxy-bypass-list')
    }
  })
  child.stdin.on('error', () => {})
  child.once('exit', code => {
    if (code) browser.send('toast', { level: 'error', message: '无法启动原生浏览窗口，请检查 WebView2 运行时' })
  })
  await new Promise<void>((resolve, reject) => {
    child.once('error', () => reject(new Error('原生浏览窗口启动失败')))
    child.once('spawn', () => {
      child.stdin.end(url.href + '\n')
      child.unref()
      resolve()
    })
  })
}
