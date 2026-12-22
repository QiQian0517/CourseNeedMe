/** 界面层的 preload：只暴露一个受类型约束的 window.api，不向页面开放任何 Node 能力。 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { observeUserInput } from './userInput'
observeUserInput(true)
import { IPC } from '../shared/types'
import type { Api } from '../shared/api'

/** Electron 会给 invoke 的异常加上一层固定前缀，这里去掉后抛出，让界面层拿到干净的提示。 */
function extractMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw.replace(/^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/, '')
}

async function invoke(method: string, ...args: unknown[]): Promise<unknown> {
  try {
    return await ipcRenderer.invoke(IPC.invoke, method, ...args)
  } catch (err) {
    throw new Error(extractMessage(err))
  }
}

// 运行时只有三个动态分发的函数；Api 上的泛型签名在编译后不存在，这里统一断言成该类型。
// 每一种事件都会在这里挂一个监听器；事件种类本来就比默认上限（10）多。
ipcRenderer.setMaxListeners(0)

const api = {
  invoke: (method: string, ...args: unknown[]): Promise<unknown> => invoke(method, ...args),
  send: (method: string, ...args: unknown[]): void => {
    ipcRenderer.send(IPC.send, method, ...args)
  },
  on: (event: string, listener: (payload: unknown) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, data: { type?: string; payload?: unknown }): void => {
      if (data && data.type === event) listener(data.payload)
    }
    ipcRenderer.on(IPC.event, handler)
    return () => {
      ipcRenderer.removeListener(IPC.event, handler)
    }
  }
} as unknown as Api

contextBridge.exposeInMainWorld('api', api)
