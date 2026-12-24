<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'
import LoginOffer from './components/LoginOffer.vue'
import type { EventApi } from '@shared/types'
import ActivityBar from './components/ActivityBar.vue'
import StatusBar from './components/StatusBar.vue'
import TabStrip from './components/TabStrip.vue'
import Toolbar from './components/Toolbar.vue'
import ExtensionsView from './components/side/ExtensionsView.vue'
import VideoPanel from './components/side/VideoPanel.vue'
import { panels } from './extensions'
import { activePanels,videoPages } from './store'
import AiView from './components/side/AiView.vue'
import HistoryView from './components/side/HistoryView.vue'
import DeveloperView from './components/side/DeveloperView.vue'
import SettingsView from './components/side/SettingsView.vue'
import { computed } from 'vue'
const videoPage=computed(()=>videoPages.value.find(p=>p.id===store.view))
const panel = computed(() => activePanels.value.find(p => p.id === store.view))
import { useViewSlot } from './composables/useViewSlot'
import { activeTab, initStore, persistUi, setSidebarWidth, store } from './store'

// 网页内容显示在主进程创建的原生视图里，这里只是一个占位，位置和大小会持续上报。
const slotEl = ref<HTMLElement | null>(null)
useViewSlot(slotEl)
void initStore()

const update = ref<string | null>(null)
onMounted(() => {
  void window.api.invoke('app.checkUpdate').then(tag => { update.value = tag }).catch(() => {})
})

function windowUpdate() { void window.api.invoke('app.installUpdate') }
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
    <main class="workspace" :class="{ 'ai-running': store.ai?.url && !store.ai.pauseReason }" aria-label="浏览区域">
      <TabStrip />
      <div class="address-area"><Toolbar /></div>
      <div class="update-slot">
        <div v-if="update" class="update" role="status">
          CourseNeedMe {{ update }} 已发布
          <button class="text-btn" @click="windowUpdate">一键更新</button>
          <button class="text-btn" @click="openRelease">在 GitHub 查看</button>
          <button class="icon-btn" title="关闭更新提示" @click="update = null"><i class="fa-solid fa-xmark"></i></button>
        </div>
      </div>
      <section class="browser">
        <div ref="slotEl" class="view-slot">
          <template v-for="page in store.tabs.tabs" :key="page.id">
            <HistoryView v-if="page.historyPage" v-show="activeTab?.id === page.id" :page="page" />
          </template>
        </div>
      </section>
      <StatusBar />
    </main>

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
        <VideoPanel v-if="videoPage" :page="videoPage.id" />
        <component v-else-if="panel" :is="panels[panel.id]" />
        <ExtensionsView v-else-if="store.view === 'extensions'" />
        <AiView v-else-if="store.view === 'ai'" />
        <DeveloperView v-else-if="store.view === 'developer' && store.settings?.developerMode" />
        <SettingsView v-else />
      </aside>
    </template>

    <ActivityBar />
  </div>
</template>

<style scoped>
.app {
  display: flex;
  height: 100%;
  overflow: hidden;
}

.workspace.ai-running {
  background: linear-gradient(115deg, #2265eb, #8538de);
}
.workspace {
  padding: 3px 3px 0;
  flex: 1;
  min-width: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto auto auto minmax(0, 1fr) auto;
  overflow: hidden;
  container-type: inline-size;
}

.address-area {
  min-width: 0;
  max-height: 55vh;
  overflow: auto;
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

.browser {
  position: relative;
  min-height: 0;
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
  max-width: max(300px, calc(100% - var(--activity-width) - 442px));
  background: var(--panel-bg);
  border-left: 1px solid var(--border);
}
</style>
