import { nativeImage, type NativeImage } from 'electron'

/** 图片是否几乎只有一种明度：视频还没解出画面时是黑块，被别的元素盖住时是纯色。 */
export function isBlankImage(image: NativeImage): boolean {
  // 只看中间的部分：截图区域的边缘可能带进一圈页面背景。
  const { width, height } = image.getSize()
  const insetX = Math.round(width * 0.1)
  const insetY = Math.round(height * 0.1)
  const center = image.crop({ x: insetX, y: insetY, width: width - insetX * 2, height: height - insetY * 2 }).resize({ width: 48 })
  const { width: count, height: rows } = center.getSize()
  const data = center.toBitmap()
  if (!count || !rows || data.length < count * rows * 4) return true
  const lumas: number[] = []
  for (let i = 0; i < count * rows; i++) lumas.push((data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3)
  lumas.sort((a, b) => a - b)
  // 比较两端各 5% 的位置：几个孤立的高亮像素（控件图标、光标）不算有内容。
  return lumas[Math.floor(lumas.length * 0.95)] - lumas[Math.floor(lumas.length * 0.05)] < 12
}

/** 这张图能不能当缩略图用：能解码，而且不是一片纯色。不能用时返回 null，界面会显示占位图标。 */
export function usableThumb(dataUrl: string | null | undefined): string | null {
  if (!dataUrl) return null
  try {
    const image = nativeImage.createFromDataURL(dataUrl)
    return image.isEmpty() || isBlankImage(image) ? null : dataUrl
  } catch {
    return null
  }
}
