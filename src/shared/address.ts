/** 无协议的本机环回地址默认使用 HTTP，明确写出的协议始终保留。 */
export function webAddress(raw: string): string | null {
  const input = raw.trim()
  if (/^https?:\/\//i.test(input)) return input
  if (!input || /\s/.test(input)) return null
  // 先识别 host:port，避免将 localhost:3000 或 example.org:8080 解析为自定义协议。
  const host = /^(localhost|\[[^\]]+\]|[\w-]+(?:\.[\w-]+)+)(?::\d+)?(?:[/?#].*)?$/i.exec(input)
  if (!host) return null
  const local = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i.test(host[1])
  return (local ? 'http://' : 'https://') + input
}
