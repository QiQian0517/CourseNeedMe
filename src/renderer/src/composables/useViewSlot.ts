import { onBeforeUnmount, onMounted, type Ref } from 'vue'

/**
 * 页面内容显示在主进程创建的原生视图（WebContentsView）里，它必须准确盖住界面上的占位元素。
 * 这里监听占位元素的尺寸变化，把它的位置和大小持续上报给主进程。
 */
export function useViewSlot(target: Ref<HTMLElement | null>): void {
  let observer: ResizeObserver | null = null
  let frame = 0
  let last = ''

  const push = (): void => {
    const el = target.value
    if (!el) return
    // 边界对齐到物理像素，高分屏（125%、150% 缩放）下页面文字才不会发虚。
    const dpr = window.devicePixelRatio || 1
    const snap = (value: number): number => Math.round(value * dpr) / dpr
    const rect = el.getBoundingClientRect()
    const x = snap(rect.left)
    const y = snap(rect.top)
    const bounds = { x, y, width: snap(rect.right) - x, height: snap(rect.bottom) - y }
    const key = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`
    if (key === last) return
    last = key
    window.api.send('view.setSlotRect', bounds)
  }

  const schedule = (): void => {
    if (frame) return
    frame = window.requestAnimationFrame(() => {
      frame = 0
      push()
    })
  }

  onMounted(() => {
    observer = new ResizeObserver(schedule)
    if (target.value) observer.observe(target.value)
    window.addEventListener('resize', schedule)
    schedule()
  })

  onBeforeUnmount(() => {
    observer?.disconnect()
    window.removeEventListener('resize', schedule)
    if (frame) window.cancelAnimationFrame(frame)
  })
}
