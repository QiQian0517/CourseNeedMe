import { createHash } from 'node:crypto'
import { net } from 'electron'
import { headerValue } from './http'

// The legacy CDN policy explicitly names *.4399.com. Only honor that reviewed
// document for public SWF files from this CDN, never for credentials or redirects.
const origin = 'https://www.4399.com'
const policy = 'https://sxiao.4399.com/crossdomain.xml'
const reviewed = '15f3ee15b73d88bd07e07a2a9d9516375b25d1d240aa19a4d6f7d2ce5d2e6116'
export async function classicHeaders(d: Electron.OnHeadersReceivedListenerDetails, enabled: () => boolean) {
  if (!/^https:\/\/sxiao\.4399\.com\/4399swf\/upload_swf\/[a-zA-Z0-9_./-]+\.swf$/.test(d.url) ||
      d.method !== 'GET' || d.statusCode !== 200 || d.resourceType !== 'xhr' ||
      d.initiatorOrigin !== origin || !enabled()) return
  const headers = d.responseHeaders ?? {}
  if (headerValue(headers, 'access-control-allow-origin') || headerValue(headers, 'access-control-allow-credentials')) return
  const response = await net.fetch(policy, { credentials: 'omit', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(3000) })
  if (!response.ok || createHash('sha256').update(new Uint8Array(await response.arrayBuffer())).digest('hex') !== reviewed) return
  if (enabled() && d.frame?.url.startsWith(origin + '/flash/') && d.frame.parent === null)
    return { ...headers, 'Access-Control-Allow-Origin': [origin] }
}
