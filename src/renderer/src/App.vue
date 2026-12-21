<script setup lang="ts">
import { ref } from 'vue'
import ActivityBar from './components/ActivityBar.vue'
import StatusBar from './components/StatusBar.vue'
import TabStrip from './components/TabStrip.vue'
import Toolbar from './components/Toolbar.vue'
import DownloadsView from './components/side/DownloadsView.vue'
import SettingsView from './components/side/SettingsView.vue'
import TranscribeView from './components/side/TranscribeView.vue'
import VideosView from './components/side/VideosView.vue'
import { useViewSlot } from './composables/useViewSlot'
import { initStore, persistUi, setSidebarWidth, store } from './store'

// 网页内容显示在主进程创建的原生视图里，这里只是一个占位，位置和大小会持续上报。
const slotEl = ref<HTMLElement | null>(null)
useViewSlot(slotEl)
void initStore()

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
    <Toolbar />
    <div class="body">
      <section class="browser">
        <div ref="slotEl" class="view-slot"></div>
      </section>

      <template v-if="store.sidebarOpen">
        <div
          class="splitter"
          title="拖动调整侧边栏宽度"
          @pointerdown.prevent="onSplitterDown"
          @pointermove="onSplitterMove"
          @pointerup="endDrag"
          @pointercancel="endDrag"
        ></div>
        <aside class="sidebar" :style="{ width: `${store.sidebarWidth}px` }">
          <VideosView v-if="store.view === 'videos'" />
          <DownloadsView v-else-if="store.view === 'downloads'" />
          <TranscribeView v-else-if="store.view === 'transcribe'" />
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
  grid-template-rows: auto auto minmax(0, 1fr) auto;
  height: 100%;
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
  flex: none;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--panel-bg);
  border-left: 1px solid var(--border);
}
</style>
