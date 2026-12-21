<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { activeTab, setView, store } from '../store'

const api = window.api
const inputEl = ref<HTMLInputElement | null>(null)
const draft = ref('')
const focused = ref(false)

const tab = activeTab

/** 地址栏显示的内容；新标签页留空，只显示占位文字。 */
const displayUrl = computed(() => {
  const current = tab.value
  return current && !current.isHome ? current.url : ''
})

// 输入过程中不被后台的跳转、重定向打断；失焦后才跟随页面地址。
watch(displayUrl, (url) => {
  if (!focused.value) draft.value = url
})
watch(
  () => store.tabs.activeTabId,
  () => {
    draft.value = displayUrl.value
  }
)
watch(
  () => store.focusAddressTick,
  async () => {
    draft.value = displayUrl.value
    await nextTick()
    inputEl.value?.focus()
    inputEl.value?.select()
  }
)

function onFocus(): void {
  draft.value = displayUrl.value
  focused.value = true
  void nextTick(() => inputEl.value?.select())
}

function onBlur(): void {
  focused.value = false
  draft.value = displayUrl.value
}

/** 交还键盘焦点，让输入的按键（空格、方向键等）继续作用于网页。 */
function release(): void {
  inputEl.value?.blur()
  api.send('view.focus')
}

function submit(): void {
  const text = draft.value.trim()
  if (text) api.send('nav.go', text)
  release()
}

function cancel(): void {
  draft.value = displayUrl.value
  release()
}

const site = computed((): { icon: string; title: string; insecure: boolean } => {
  const url = tab.value?.url ?? ''
  const scheme = url.slice(0, url.indexOf(':'))
  switch (scheme) {
    case 'https':
      return { icon: 'fa-lock', title: '连接安全（HTTPS）', insecure: false }
    case 'http':
      return { icon: 'fa-lock-open', title: '连接不安全（HTTP）', insecure: true }
    case 'file':
      return { icon: 'fa-file', title: '本地文件', insecure: false }
    case 'data':
      return { icon: 'fa-triangle-exclamation', title: '内置页面', insecure: false }
    default:
      return { icon: 'fa-magnifying-glass', title: '搜索或输入网址', insecure: false }
  }
})
</script>

<template>
  <div class="toolbar">
    <button class="icon-btn" title="后退 (Alt+←)" :disabled="!tab?.canGoBack" @click="api.send('nav.back')">
      <i class="fa-solid fa-arrow-left"></i>
    </button>
    <button class="icon-btn" title="前进 (Alt+→)" :disabled="!tab?.canGoForward" @click="api.send('nav.forward')">
      <i class="fa-solid fa-arrow-right"></i>
    </button>
    <button
      v-if="tab?.isLoading"
      class="icon-btn"
      title="停止加载 (Esc)"
      @click="api.send('nav.stop')"
    >
      <i class="fa-solid fa-xmark"></i>
    </button>
    <button v-else class="icon-btn" title="重新加载 (F5)" @click="api.send('nav.reload')">
      <i class="fa-solid fa-rotate-right"></i>
    </button>
    <button class="icon-btn" title="回到新标签页" @click="api.send('nav.home')">
      <i class="fa-solid fa-house"></i>
    </button>

    <form class="omnibox" :class="{ focused }" @submit.prevent="submit">
      <i class="fa-solid site-icon" :class="[site.icon, { insecure: site.insecure }]" :title="site.title"></i>
      <input
        ref="inputEl"
        v-model="draft"
        class="omnibox-input"
        placeholder="搜索或输入网址"
        title="网址 (Ctrl+L)"
        spellcheck="false"
        autocomplete="off"
        @focus="onFocus"
        @blur="onBlur"
        @keydown.esc.prevent="cancel"
      />
    </form>

    <button
      class="icon-btn"
      :class="{ 'is-on': store.sidebarOpen && store.view === 'videos' }"
      title="当前页面视频"
      @click="setView('videos')"
    >
      <i class="fa-solid fa-photo-film"></i>
    </button>
    <button
      class="icon-btn"
      :class="{ 'is-on': store.sidebarOpen && store.view === 'downloads' }"
      title="下载任务 (Ctrl+J)"
      @click="setView('downloads')"
    >
      <i class="fa-solid fa-download"></i>
    </button>

    <i v-if="tab?.isLoading" class="loading-bar"></i>
  </div>
</template>

<style scoped>
.toolbar {
  position: relative;
  display: flex;
  align-items: center;
  gap: 2px;
  height: 44px;
  padding: 0 8px;
  background: var(--toolbar-bg);
}

.omnibox {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  height: 32px;
  margin: 0 8px;
  padding: 0 6px 0 12px;
  border-radius: 16px;
  background: var(--hover);
  transition:
    background-color 0.15s,
    box-shadow 0.15s;
}

.omnibox:hover {
  background: var(--active);
}

.omnibox.focused {
  background: var(--input-bg);
  box-shadow:
    0 0 0 1px var(--accent),
    var(--shadow);
}

.site-icon {
  margin-right: 8px;
  color: var(--text-3);
  font-size: 12px;
}

.site-icon.insecure {
  color: var(--warning);
}

.omnibox-input {
  flex: 1;
  min-width: 0;
  height: 100%;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text);
  font-size: 13.5px;
}

.omnibox-input::placeholder {
  color: var(--text-3);
}

/* 加载中：地址栏下方一条来回滑动的细线。 */
.loading-bar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2px;
  overflow: hidden;
  pointer-events: none;
}

.loading-bar::before {
  content: '';
  display: block;
  width: 36%;
  height: 100%;
  border-radius: 2px;
  background: var(--accent);
  animation: slide 1.1s ease-in-out infinite;
}
</style>
