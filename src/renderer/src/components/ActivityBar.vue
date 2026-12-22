<script setup lang="ts">
import AiMark from './AiMark.vue'
import { computed } from 'vue'
import type { SidebarView } from '@shared/types'
import { activeDownloads, activeTranscriptions, setSidebarOpen, setView, store } from '../store'

const ITEMS: ReadonlyArray<{ id: SidebarView; icon: string; label: string }> = [
  { id: 'ai', icon: '', label: 'AI 控制' },
  { id: 'videos', icon: 'fa-photo-film', label: '当前页面视频' },
  { id: 'downloads', icon: 'fa-download', label: '下载任务' },
  { id: 'transcribe', icon: 'fa-closed-captioning', label: '转写' },
  { id: 'settings', icon: 'fa-gear', label: '设置' }
]

/** 角标：视频数、进行中的下载数、进行中的转写数。 */
const counts = computed(
  (): Record<SidebarView, number> => ({
    videos: store.videos.items.length,
    downloads: activeDownloads.value.length,
    transcribe: activeTranscriptions.value.length,
    history: 0,
    ai: 0,
    settings: 0
  })
)

function badgeOf(id: SidebarView): string | null {
  const count = counts.value[id]
  return count > 0 ? (count > 99 ? '99+' : String(count)) : null
}
</script>

<template>
  <nav class="activity-bar">
    <button
      v-for="item in ITEMS"
      :key="item.id"
      class="entry"
      :class="{ active: store.sidebarOpen && store.view === item.id }"
      :title="item.label"
      :aria-label="item.label"
      @click="setView(item.id)"
    >
      <AiMark v-if="item.id === 'ai'" />
      <i v-else class="fa-solid" :class="item.icon"></i>
      <span v-if="badgeOf(item.id)" class="badge">{{ badgeOf(item.id) }}</span>
    </button>

    <span class="spacer"></span>

    <button
      class="entry"
      :title="store.sidebarOpen ? '收起侧边栏' : '展开侧边栏'"
      @click="setSidebarOpen(!store.sidebarOpen)"
    >
      <i class="fa-solid" :class="store.sidebarOpen ? 'fa-angles-right' : 'fa-angles-left'"></i>
    </button>
  </nav>
</template>

<style scoped>
.activity-bar {
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  width: var(--activity-width);
  background: var(--activity-bg);
}

.entry {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--activity-width);
  height: 46px;
  color: var(--activity-fg);
  font-size: 21px;
  transition:
    background-color 0.12s,
    color 0.12s;
}

.entry:hover {
  background: var(--activity-hover-bg);
  color: var(--activity-fg-active);
}

/* 与 VS Code 一致：当前页面的图标亮起，并在朝向内容的一侧亮出一条竖线。 */
.entry.active {
  color: var(--activity-fg-active);
}

.entry.active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 8px;
  bottom: 8px;
  width: 2px;
  background: var(--activity-fg-active);
}

.badge {
  position: absolute;
  top: 5px;
  right: 6px;
  min-width: 17px;
  height: 17px;
  padding: 0 4px;
  border-radius: 9px;
  background: #3f93f4;
  color: #ffffff;
  font-size: 11px;
  font-weight: 700;
  line-height: 17px;
  text-align: center;
}

.spacer {
  flex: 1;
}
</style>
