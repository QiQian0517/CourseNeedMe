export const latest = 'https://api.github.com/repos/QiQian0517/CourseNeedMe/releases/latest'
const stable = /^v?(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/

export async function checkUpdate(current: string, request: (url: string, init: RequestInit) => Promise<Response>, timeout = 4000): Promise<string | null> {
  try {
    const response = await request(latest, {
      credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(timeout),
      headers: { Accept: 'application/vnd.github+json' }
    })
    if (!response.ok) return null
    return newer(current, await response.json())
  } catch { return null }
}

export function newer(current:string,data:any):string|null {
    if (!data || data.draft !== false || data.prerelease !== false || typeof data.tag_name !== 'string') return null
    const from = stable.exec(current)
    const to = stable.exec(data.tag_name)
    if (!from || !to) return null
    for (let i = 1; i <= 3; i++) {
      const diff = Number(to[i]) - Number(from[i])
      if (diff) return diff > 0 ? data.tag_name : null
    }

  return null
}
