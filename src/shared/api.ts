import type { EventApi, InvokeApi, SendApi } from './types'

/**
 * contextBridge 暴露给界面层的唯一入口 window.api。
 * 三类通道：invoke（需要返回值）、send（单向通知）、on（订阅主进程事件，返回取消订阅函数）。
 */
export interface Api {
  invoke<K extends keyof InvokeApi>(method: K, ...args: InvokeApi[K]['args']): Promise<InvokeApi[K]['result']>
  send<K extends keyof SendApi>(method: K, ...args: SendApi[K]): void
  on<K extends keyof EventApi>(event: K, listener: (payload: EventApi[K]) => void): () => void
}
