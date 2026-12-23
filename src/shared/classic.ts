// Serialized into the page world. Keep this function self-contained and free of IPC.
export function installClassic(gameFrame = false) {
  for (const target of [window, document, Element.prototype]) {
    if (!('attachEvent' in target)) Object.defineProperty(target, 'attachEvent', {
      configurable: true, writable: true,
      value(this: EventTarget, name: string, handler: EventListener) {
        this.addEventListener(name.replace(/^on/, ''), handler)
        return true
      }
    })
    if (!('detachEvent' in target)) Object.defineProperty(target, 'detachEvent', {
      configurable: true, writable: true,
      value(this: EventTarget, name: string, handler: EventListener) {
        this.removeEventListener(name.replace(/^on/, ''), handler)
      }
    })
  }
  const inject = () => {
    if (!document.head || 'RufflePlayer' in window) return
    const style = document.createElement('style')
    style.textContent = 'ruffle-embed, ruffle-object { max-width: 100%; }'
    document.head.appendChild(style)
    const publicPath = 'cnm-classic://player/'
    Object.assign(window, { RufflePlayer: { config: {
      publicPath, openUrlMode: 'deny',
      ...(location.origin === 'https://www.4399.com' && location.pathname.startsWith('/flash/')
        ? { autoplay: 'auto' }
        : { autoplay: gameFrame ? 'auto' : 'off', allowScriptAccess: false })
    } } })
    const script = document.createElement('script')
    script.src = publicPath + 'ruffle.js'
    document.head.appendChild(script)
  }
  if (document.head) inject()
  else {
    const observer = new MutationObserver(() => {
      if (document.head) {
        observer.disconnect()
        inject()
      }
    })
    observer.observe(document, { childList: true, subtree: true })
  }
}
