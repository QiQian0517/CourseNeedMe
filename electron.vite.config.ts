import { fileURLToPath } from 'node:url'
import { defineConfig } from 'electron-vite'
import vue from '@vitejs/plugin-vue'

const src = (p: string): string => fileURLToPath(new URL(p, import.meta.url))

export default defineConfig({
  // 不设置 package.json 的 "type": "module"，主进程与 preload 均输出 CommonJS，
  // 这样 sandbox: true 的渲染进程才能加载 preload。
  main: {},
  preload: {
    // Sandboxed preloads cannot require a shared chunk from disk.
    plugins: [{
      name: 'inline-preload-input',
      enforce: 'pre',
      resolveId(id, importer) {
        if (id === './userInput' && importer)
          return src('src/preload/userInput.ts') + '?entry=' + importer.split('/').pop()
      }
    }],
    build: {
      rollupOptions: {
        input: {
          index: src('src/preload/index.ts'),
          chooser: src('src/preload/chooser.ts'),
          view: src('src/preload/view.ts')
        }
      }
    }
  },
  renderer: {
    publicDir: src('src/renderer/public'),
    resolve: {
      alias: { '@shared': src('src/shared') }
    },
    build: {
      rollupOptions: {
        input: {
          index: src('src/renderer/index.html'),
          newtab: src('src/renderer/newtab.html')
        }
      }
    },
    plugins: [vue()]
  }
})
