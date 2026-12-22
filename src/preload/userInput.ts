import { ipcRenderer } from 'electron'

// Only local mouse coordinates are used to distinguish injected events. Never send text or keys.
export function observeUserInput(shell: boolean) {
  let last = 0
  const notify = (event: Event) => {
    if (!event.isTrusted) return
    // Page key presses are intercepted before dispatch in Browser.installShortcuts.
    if (!shell && (event.type === 'keydown' || event.type === 'beforeinput')) return
    if (event.type === 'pointermove' && !(event as PointerEvent).buttons) return
    if (shell) {
      const target = event.target
      if (!(target instanceof Element) || !target.closest('.workspace') || target.closest('[data-ai-control]')) return
    }
    const now = Date.now()
    // The first wheel after a click may occur immediately after resuming control.
    if (event.type === 'pointermove' && now - last < 100) return
    if (event instanceof WheelEvent && !event.deltaX && !event.deltaY) return
    last = now
    const mouse = !shell && event instanceof MouseEvent
    ipcRenderer.send('course:user-input', mouse ? {type: event.type, x: event.clientX, y: event.clientY} : null)
  }
  for (const event of ['pointerdown', 'pointermove', 'wheel', 'keydown', 'beforeinput', 'compositionstart', 'touchstart', 'drop'])
    window.addEventListener(event, notify, { capture: true, passive: true })
}
