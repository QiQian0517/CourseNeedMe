/// <reference types="vite/client" />

declare module '*.vue' {
  import type { DefineComponent } from 'vue'
  const component: DefineComponent<Record<string, never>, Record<string, never>, unknown>
  export default component
}

import type { Api } from '../../shared/api'

declare global {
  interface Window {
    /** 由界面层 preload 通过 contextBridge 暴露 */
    api: Api
  }
}

export {}
