<script setup lang="ts">
import { computed, ref } from 'vue'
import type { VideoKind } from '@shared/types'
import { hostOf } from '@shared/media'
import VideoCard from './VideoCard.vue'
import SideHeader from './SideHeader.vue'
import { activeTab, setView, store, toast } from '../../store'

const api = window.api

const query = ref('')
const filter = ref<'all' | VideoKind>('all')

const FILTERS: ReadonlyArray<{ id: 'all' | VideoKind; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'file', label: '文件' },
  { id: 'hls', label: 'HLS' },
  { id: 'dash', label: 'DASH' }
]

const items = computed(() => store.videos.items)

const counts = computed((): Record<'all' | VideoKind, number> => {
  const result = { all: items.value.length, file: 0, hls: 0, dash: 0, segment: 0 }
  for (const item of items.value) result[item.kind]++
  return result
})

const filtered = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  return items.value.filter((item) => {
    if (filter.value !== 'all' && item.kind !== filter.value) return false
    return !keyword || item.name.toLowerCase().includes(keyword) || item.url.toLowerCase().includes(keyword)
  })
})

const hasSegments = computed(() => items.value.some((item) => item.kind === 'segment'))

const state = computed((): 'waiting' | 'loading' | 'home' | 'empty' | 'list' => {
  if (!store.ready) return 'waiting'
  if (items.value.length) return 'list'
  if (store.videos.loading) return 'loading'
  return activeTab.value?.isHome ? 'home' : 'empty'
})

const siteName = computed(() => {
  const tab = activeTab.value
  if (!tab || tab.isHome) return ''
  return hostOf(tab.url) || tab.title
})

function rescan(): void {
  api.send('videos.rescan')
}

/** 把当前筛选结果里所有可下载的视频加入队列。 */
async function downloadAll(): Promise<void> {
  const targets = filtered.value.filter((item) => !item.drm && !item.stale)
  let failed = 0
  for (const item of targets) {
    try {
      await api.invoke('downloads.add', item.id, { name: item.name })
    } catch {
      failed++
    }
  }
  if (!targets.length) return
  toast(failed ? 'error' : 'success', `已加入下载队列：${targets.length - failed} 个${failed ? `，${failed} 个未能添加` : ''}`)
  if (failed < targets.length) setView('downloads', { forceOpen: true })
}
</script>

<template>
  <section class="videos-view">
    <SideHeader title="当前页面视频" :subtitle="siteName">
      <button class="icon-btn" title="重新扫描页面" @click="rescan">
        <i class="fa-solid fa-arrows-rotate"></i>
      </button>
      <button v-if="items.length" class="btn" title="把列表中的视频全部加入下载队列" @click="downloadAll">
        <i class="fa-solid fa-download"></i>
        全部下载
      </button>
    </SideHeader>

    <div v-if="state === 'list'" class="filters">
      <div class="search">
        <i class="fa-solid fa-magnifying-glass"></i>
        <input v-model="query" class="search-input" placeholder="筛选名称或地址" spellcheck="false" />
      </div>
      <div class="chips">
        <button
          v-for="entry in FILTERS"
          :key="entry.id"
          class="chip"
          :class="{ active: filter === entry.id }"
          @click="filter = entry.id"
        >
          {{ entry.label }}<span class="chip-count">{{ counts[entry.id] }}</span>
        </button>
      </div>
    </div>

    <div class="list scroll-y">
      <template v-if="state === 'list'">
        <VideoCard v-for="item in filtered" :key="item.id" :item="item" />
        <p v-if="!filtered.length" class="hint">没有符合筛选条件的视频</p>
        <p v-else-if="hasSegments" class="hint">
          「分片」是播放器直接请求的媒体片段（未提供播放列表），通常不包含音轨。
        </p>
      </template>

      <div v-else-if="state === 'loading' || state === 'waiting'" class="empty">
        <div class="skeletons">
          <i v-for="n in 2" :key="n" class="skeleton pulse"></i>
        </div>
        <p>正在分析页面…</p>
      </div>

      <div v-else class="empty">
        <span class="empty-icon"><i class="fa-solid" :class="state === 'home' ? 'fa-photo-film' : 'fa-video-slash'"></i></span>
        <h3>{{ state === 'home' ? '在左侧打开一个网页吧' : '这个页面没有发现视频' }}</h3>
        <p v-if="state === 'home'">打开包含视频的网页后，这里会自动列出可以下载的视频。</p>
        <template v-else>
          <p>有些网站要点击播放后才会加载视频，或者使用了受保护的播放方式。</p>
          <button class="btn" @click="rescan"><i class="fa-solid fa-arrows-rotate"></i>重新扫描</button>
        </template>
      </div>
    </div>
  </section>
</template>

<style scoped>
.videos-view {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}

.filters {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px 4px;
}

.search {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--input-bg);
  color: var(--text-3);
}

.search:focus-within {
  border-color: var(--accent);
}

.search-input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text);
}

.search-input::placeholder {
  color: var(--text-3);
}

.chips {
  display: flex;
  gap: 2px;
}

.chip {
  height: 24px;
}

.list {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 8px 12px 14px;
}

.hint {
  margin: 2px 0 0;
  color: var(--text-3);
  font-size: 12px;
}

.empty {
  margin: auto;
  max-width: 300px;
  padding: 24px;
  text-align: center;
  color: var(--text-2);
}

.empty-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 64px;
  height: 64px;
  margin-bottom: 12px;
  border-radius: 50%;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 26px;
}

.empty h3 {
  margin: 0 0 6px;
  color: var(--text);
  font-size: 15px;
}

.empty p {
  margin: 0 0 14px;
}

.skeletons {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 18px;
}

.skeleton {
  display: block;
  width: 260px;
  height: 92px;
  border-radius: 10px;
  background: var(--hover);
}
</style>
