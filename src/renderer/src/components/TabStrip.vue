<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import type { TabInfo } from '@shared/types'
import { store } from '../store'

const api = window.api
const brokenFavicons = ref(new Set<string>())

const dragging = ref<number | null>(null)
const destination = ref<number | null>(null)

function startDrag(event: DragEvent, id: number): void {
  if (!event.dataTransfer) return
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('application/x-courseneedme-tab', String(id))
  dragging.value = id
}

function dragOver(event: DragEvent, id: number): void {
  if (dragging.value === null) return
  event.preventDefault()
  destination.value = id
}

function endDrag(): void {
  dragging.value = destination.value = null
}

function dropTab(event: DragEvent, id: number): void {
  if (dragging.value === null) return
  event.preventDefault()
  api.send('tabs.move', dragging.value, id)
  endDrag()
}

const list = ref<HTMLElement>()
function revealActive(): void {
  if (dragging.value !== null) return
  list.value?.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
watch(() => store.tabs.activeTabId, revealActive, { flush: 'post' })
const resize = new ResizeObserver(revealActive)
onMounted(() => { if (list.value) resize.observe(list.value) })
onUnmounted(() => resize.disconnect())

function scrollTabs(event: WheelEvent): void {
  const el = list.value
  if (!el || event.ctrlKey || event.shiftKey || event.deltaX || el.scrollWidth <= el.clientWidth) return
  event.preventDefault()
  el.scrollLeft += event.deltaY * (event.deltaMode === 1 ? 16 : 1)
}

function revealTab(event: TransitionEvent): void {
  const tab = event.currentTarget as HTMLElement
  if (event.propertyName === 'flex-basis' && tab.matches(':hover') && dragging.value === null) {
    tab.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
  }
}

function tooltip(tab: TabInfo): string {
  return tab.isHome ? '新建标签页' : `${tab.title || tab.url || '未命名'}\n${tab.url}`
}

function onFaviconError(tab: TabInfo): void {
  if (tab.favicon) brokenFavicons.value.add(tab.favicon)
}

// 双击标签栏空白处新建标签页；点在标签或按钮上时不触发。
function onStripDoubleClick(event: MouseEvent): void {
  if ((event.target as HTMLElement).closest('.tab, .new-tab')) return
  api.send('tabs.create')
}
</script>

<template>
  <div class="tab-strip" :class="{ dragging: dragging !== null }" @dblclick="onStripDoubleClick">
    <div ref="list" class="tab-list" :style="{ '--count': store.tabs.tabs.length }" @wheel="scrollTabs">
      <div
        v-for="tab in store.tabs.tabs"
        :key="tab.id"
        :data-tab-id="tab.id"
        :data-ai-history="tab.historyPage === 'ai'"
        class="tab"
        :class="{ active: tab.id === store.tabs.activeTabId, incognito: tab.incognito }"
        :title="tooltip(tab)"
        draggable="true"
        :data-moving="dragging === tab.id"
        :data-target="destination === tab.id && dragging !== tab.id"
        @dragstart="startDrag($event, tab.id)"
        @dragover="dragOver($event, tab.id)"
        @drop="dropTab($event, tab.id)"
        @dragend="endDrag"
        @transitionend.self="revealTab"
        @click="api.send('tabs.activate', tab.id)"
        @auxclick.middle.prevent="api.send('tabs.close', tab.id)"
      >
        <span class="tab-icon">
          <i v-if="tab.historyPage" class="fa-solid fa-clock-rotate-left"></i>
          <i v-else-if="tab.incognito" class="fa-solid fa-user-secret"></i>
          <i v-else-if="tab.isLoading" class="fa-solid fa-spinner spin"></i>
          <img v-else-if="tab.isHome" src="/CourseNeedMe.svg" alt="" />
          <img v-else-if="tab.favicon && !brokenFavicons.has(tab.favicon)" :src="tab.favicon" alt="" @error="onFaviconError(tab)" />
          <i v-else class="fa-solid fa-globe"></i>
        </span>
        <span class="tab-title">{{ tab.isHome ? '新建标签页' : tab.title || tab.url || '未命名' }}</span>
        <button class="tab-close" draggable="true" @dragstart.stop.prevent title="关闭标签页 (Ctrl+W)" @click.stop="api.send('tabs.close', tab.id)">
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>
    </div>

    <button class="icon-btn new-tab" title="新建普通标签页 (Ctrl+T)" @click="api.send('tabs.create')">
      <i class="fa-solid fa-plus"></i>
    </button>
    <button class="icon-btn new-tab private-tab" title="新建无痕标签页 (Ctrl+Shift+N)" @click="api.send('tabs.private')">
      <i class="fa-solid fa-user-secret"></i>
    </button>
  </div>
</template>

<style scoped>
.incognito .tab-icon, .private-tab { color: #9671e3; }
.tab.incognito.active { box-shadow: inset 0 3px #9671e3; }
.tab-strip {
  display: flex;
  align-items: flex-end;
  gap: 2px;
  height: 38px;
  padding: 5px 8px 0;
  background: var(--chrome-bg);
  border-bottom: 1px solid var(--chrome-border);
  color: var(--chrome-fg);
  min-width: 0;
  overflow: clip;
}

.tab-list {
  --tab-width: 240px;
  --gap: 2px;
  display: flex;
  flex: 1;
  min-width: 0;
  height: 100%;
  gap: var(--gap);
  /* Follow the last tab until the strip fills, then keep both actions in view. */
  max-width: calc(var(--count) * (var(--tab-width) + var(--gap)) - var(--gap));
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
}

.tab-list::-webkit-scrollbar {
  display: none;
}

.tab {
  display: flex;
  align-items: center;
  flex: 1 0 54px;
  container-type: inline-size;
  min-width: 54px;
  max-width: min(var(--tab-width), 100%);
  height: 100%;
  padding: 0 4px;
  border-radius: 9px 9px 0 0;
  cursor: default;
  --slide: 300ms cubic-bezier(0.35, 0, 0.2, 1);
  transition: flex-basis var(--slide), flex-grow var(--slide), background-color 160ms;
}

.tab-strip:not(.dragging) .tab:hover,
.tab[data-moving="true"] {
  flex: 0 0 var(--tab-width);
  background: var(--hover);
}

.tab[data-moving="true"] {
  opacity: 0.55;
}

.tab[data-target="true"] {
  outline: 2px solid var(--chrome-fg);
  outline-offset: -2px;
}

.tab-icon {
  pointer-events: none;
}


.tab.active {
  background: var(--toolbar-bg);
  box-shadow: 0 1px 0 0 var(--toolbar-bg);
}

.tab-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 16px;
  height: 16px;
  margin: 0 7px 0 6px;
  transition: margin 160ms ease;
  color: var(--text-2);
  font-size: 13px;
}

.tab-icon img {
  width: 16px;
  height: 16px;
}

.tab-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  transition: opacity 150ms ease;
}

.tab-close {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 20px;
  height: 20px;
  margin-left: 4px;
  border-radius: 5px;
  color: var(--text-2);
  font-size: 11px;
  opacity: 0;
  visibility: hidden;
  transition: opacity 150ms ease, visibility 150ms, background-color 120ms;
}

.tab[data-ai-history="true"].ai-closing .tab-close,
.tab:hover .tab-close {
  opacity: 1;
  visibility: visible;
}

.tab-close:hover {
  background: var(--active);
  color: var(--text);
}

@container (max-width: 70px) {
  .tab-title {
    display: none;
  }

  .tab-icon {
    margin: 0 auto;
  }
}

.new-tab {
  flex: none;
  margin: 0 0 3px 6px;
  color: var(--chrome-fg);
}

.new-tab:hover {
  background: var(--active);
}
</style>
