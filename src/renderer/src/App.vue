<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'
import LoginOffer from './components/LoginOffer.vue'
import type { EventApi } from '@shared/types'
import ActivityBar from './components/ActivityBar.vue'
import StatusBar from './components/StatusBar.vue'
import TabStrip from './components/TabStrip.vue'
import Toolbar from './components/Toolbar.vue'
import DownloadsView from './components/side/DownloadsView.vue'
import AiView from './components/side/AiView.vue'
import HistoryView from './components/side/HistoryView.vue'
import SettingsView from './components/side/SettingsView.vue'
import TranscribeView from './components/side/TranscribeView.vue'
import VideosView from './components/side/VideosView.vue'
import { useViewSlot } from './composables/useViewSlot'
import { initStore, persistUi, setSidebarWidth, store } from './store'

// 网页内容显示在主进程创建的原生视图里，这里只是一个占位，位置和大小会持续上报。
const slotEl = ref<HTMLElement | null>(null)
useViewSlot(slotEl)
void initStore()

const update = ref<string | null>(null)
onMounted(() => {
  void window.api.invoke('app.checkUpdate').then(tag => { update.value = tag }).catch(() => {})
})

function openRelease(): void {
  if (!update.value) return
  void window.api.invoke('shell.openExternal', 'https://github.com/QiQian0517/CourseNeedMe/releases/tag/' + update.value).catch(() => {})
}

const offer = ref<EventApi['password-offer']>(null)
onUnmounted(window.api.on('password-offer', value => { offer.value = value }))
const dragging = ref(false)

function onSplitterDown(event: PointerEvent): void {
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  dragging.value = true
}

function onSplitterMove(event: PointerEvent): void {
  if (!dragging.value) return
  // 活动栏贴在最右侧，侧边栏宽度 = 视口右边缘到指针的距离减去活动栏宽度。
  const activityWidth =
    parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--activity-width')) || 48
  setSidebarWidth(window.innerWidth - event.clientX - activityWidth)
}

function endDrag(): void {
  if (!dragging.value) return
  dragging.value = false
  persistUi()
}
</script>

<template>
  <div class="app" :class="{ dragging }">
    <TabStrip />
    <div class="address-area"><Toolbar /></div>
    <div class="update-slot">
      <div v-if="update" class="update" role="status">
        CourseNeedMe {{ update }} 已发布
        <button class="text-btn" @click="openRelease">查看更新并下载</button>
        <button class="icon-btn" title="关闭更新提示" @click="update = null"><i class="fa-solid fa-xmark"></i></button>
      </div>
    </div>
    <div class="body">
      <section class="browser">
        <div ref="slotEl" class="view-slot"></div>
      </section>

      <template v-if="store.sidebarOpen || offer">
        <div
          class="splitter"
          title="拖动调整侧边栏宽度"
          @pointerdown.prevent="onSplitterDown"
          @pointermove="onSplitterMove"
          @pointerup="endDrag"
          @pointercancel="endDrag"
        ></div>
        <aside class="sidebar" :style="{ width: `${store.sidebarWidth}px` }">
          <LoginOffer v-if="offer" :key="offer.id" :offer="offer" />
          <VideosView v-if="store.view === 'videos'" />
          <DownloadsView v-else-if="store.view === 'downloads'" />
          <TranscribeView v-else-if="store.view === 'transcribe'" />
          <HistoryView v-else-if="store.view === 'history'" />
          <AiView v-else-if="store.view === 'ai'" />
          <SettingsView v-else />
        </aside>
      </template>

      <ActivityBar />
    </div>
    <StatusBar />
  </div>
</template>

<style scoped>
.app {
  display: grid;
  grid-template-rows: auto auto auto minmax(0, 1fr) auto;
  height: 100%;
}

.update {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  background: var(--accent-soft);
  color: var(--text);
  padding: 3px 10px;
}

.app.dragging {
  cursor: col-resize;
}

.body {
  display: flex;
  min-height: 0;
  position: relative;
}

.browser {
  position: relative;
  flex: 1;
  min-width: 0;
  background: var(--page-bg);
}

.view-slot {
  position: absolute;
  inset: 0;
}

.splitter {
  flex: none;
  width: 4px;
  margin: 0 -2px 0 0;
  z-index: 2;
  cursor: col-resize;
  background: transparent;
  transition: background-color 0.15s;
}

.splitter:hover,
.dragging .splitter {
  background: var(--accent);
}

.sidebar {
  position: relative;
  flex: none;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--panel-bg);
  border-left: 1px solid var(--border);
}
</style>
