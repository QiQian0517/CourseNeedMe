import type { Session } from 'electron'
// Only count requests; no URLs or header values are retained.
const sessions = new WeakMap<Session,Map<number,number>>()
export function trackNetwork(session:Session) {
  const requests=new Map<number,number>()
  sessions.set(session,requests)
  session.webRequest.onBeforeRequest((event,done)=>{
    if(event.webContentsId && event.resourceType!=='webSocket') requests.set(event.id,event.webContentsId)
    done({})
  })
  const end=(event:{id:number})=>{requests.delete(event.id)}
  session.webRequest.onCompleted(end)
  session.webRequest.onErrorOccurred(end)
}
export function pending(session:Session,id:number){
  let count=0
  sessions.get(session)?.forEach(owner=>{if(owner===id) count++})
  return count
}
