<script setup lang="ts">
import { videoEnabled } from '../store'
import AiMark from './AiMark.vue'
import { computed, ref, watch } from 'vue'
import { activeDownloads, setView, store } from '../store'

const now = ref(Date.now())
watch(() => store.ai?.pauseUntil, (until, _, cleanup) => {
  if (!until) return
  now.value = Date.now()
  const timer = setInterval(() => { now.value = Date.now() }, 250)
  cleanup(() => clearInterval(timer))
}, { immediate: true })
const seconds = computed(() => Math.max(0, Math.ceil(((store.ai?.pauseUntil || 0) - now.value) / 1000)))
const pauseAI = () => window.api.invoke('ai.change', store.ai?.pauseReason ? 'resume' : 'pause')
const stopAI = () => window.api.invoke('ai.change', 'stop')
const videoCount = computed(() => store.videos.items.length)

const toastIcon = computed(() => {
  switch (store.toast?.level) {
    case 'error':
      return 'fa-circle-exclamation'
    case 'success':
      return 'fa-circle-check'
    default:
      return 'fa-circle-info'
  }
})

/** 所有进行中任务的平均进度；流任务的进度按分片计算，可能暂时未知。 */
const downloadSummary = computed((): string => {
  const active = activeDownloads.value
  if (!active.length) return store.downloads.length ? `共 ${store.downloads.length} 项` : ''
  const percents = active.map((task) => task.percent).filter((value): value is number => value != null)
  if (!percents.length) return `${active.length} 个准备中`
  const avg = Math.round(percents.reduce((sum, value) => sum + value, 0) / percents.length)
  return `${active.length} 个 · ${avg}%`
})

const toastText = computed(() => store.toast?.message ?? '')
</script>

<template>
  <footer class="status-bar" :class="{ running: store.ai?.url && !store.ai.pauseReason, paused: store.ai?.pauseReason }">
    <span class="target" :title="store.targetUrl">{{ store.targetUrl }}</span>

    <Transition name="fade">
      <span v-if="store.toast" :key="store.toast.id" class="toast" :class="store.toast.level" :title="toastText">
        <i class="fa-solid" :class="toastIcon"></i>
        <span class="toast-text">{{ toastText }}</span>
      </span>
    </Transition>

    <span class="spacer"></span>
    <button v-if="store.ai?.url" class="item on" aria-label="打开 AI 控制页" title="打开 AI 控制" @click="setView('ai', {forceOpen:true})">
      <AiMark /> {{ store.ai.pauseReason === 'manual' ? '手动暂停' : store.ai.pauseReason ? '用户操作中' : '已开启' }}
    </button>
    <button v-if="store.ai?.url" class="item pause-ai" data-ai-control @click="pauseAI"
      :title="store.ai.pauseReason ? '立即恢复 AI 操作' : '暂停操作，仅允许读取，两分钟后关闭服务'">
      <i class="fa-solid" :class="store.ai.pauseReason ? 'fa-play' : 'fa-pause'"></i>
      {{ store.ai.pauseReason ? '恢复' : '暂停' }}
      <span v-if="store.ai.pauseReason">{{ seconds }}秒后{{ store.ai.pauseReason === 'manual' ? '终止' : '恢复' }}</span>
    </button>
    <button v-if="store.ai?.url" data-ai-control class="item" style="font-weight:600;background:#a71930" title="立即停止 AI 控制" @click="stopAI">
      <i class="fa-solid fa-stop"></i>终止
    </button>

    <button
      class="item"
      v-if="videoEnabled"
      :class="{ dim: videoCount === 0, on: store.sidebarOpen && store.view === 'videos' }"
      :title="videoCount ? `当前页面发现 ${videoCount} 个视频` : '当前页面没有发现视频'"
      @click="setView('videos', { forceOpen: true })"
    >
      <i class="fa-solid fa-photo-film"></i>
      <span>{{ videoCount }}</span>
    </button>
    <button
      v-if="videoEnabled && store.downloads.length"
      class="item"
      :class="{ on: store.sidebarOpen && store.view === 'downloads' }"
      title="下载任务 (Ctrl+J)"
      @click="setView('downloads', { forceOpen: true })"
    >
      <i class="fa-solid fa-arrow-down"></i>
      <span>{{ downloadSummary }}</span>
    </button>
  </footer>
</template>

<style scoped>
.status-bar.running { background: linear-gradient(105deg, #205add, #7633d1); }
.status-bar.paused { background: #424957; }
.pause-ai { font-variant-numeric: tabular-nums; font-weight: 600; }
.status-bar [data-ai-control] { flex: none; }
.status-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  overflow: hidden;
  white-space: nowrap;
  height: var(--status-height);
  padding: 0 10px;
  background: var(--status-bg);
  color: var(--status-fg);
  font-size: 12px;
  user-select: none;
}

.target {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.92;
}

.toast {
  display: flex;
  align-items: center;
  gap: 6px;
  max-width: 62%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}

.toast-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.toast.error i {
  color: #fecaca;
}

.toast.success i {
  color: #bbf7d0;
}

.spacer {
  flex: none;
}

.item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 100%;
  padding: 0 7px;
  color: var(--status-fg);
  cursor: pointer;
}

.item:hover,
.item.on {
  background: var(--status-hover-bg);
}

.item.dim {
  opacity: 0.7;
}
@container (max-width: 465px) {
  .status-bar:has(.pause-ai) .item:not([data-ai-control]) { display: none; }
}
@container (max-width: 540px) {
  .status-bar { gap: 3px; padding: 0 4px; }
  .item { padding: 0 4px; flex: none; }
  .toast { min-width: 0; }
  .spacer { display: none; }
}
</style>
