<script setup lang="ts">
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'
import type { HistoryEntry, TabInfo, EventApi } from '@shared/types'
const props = defineProps<{ page: TabInfo }>()
const managed = props.page.historyPage === 'ai'
const preview = shallowRef<EventApi['history-preview']>()
let animation = 0
import SideHeader from './SideHeader.vue'

const api = window.api
const entries = shallowRef<HistoryEntry[]>([])
const keyword = ref('')
const period = ref('all')
const start = ref('')
const end = ref('')
const now = ref(Date.now())
const limit = ref(100)
const pending = shallowRef<number[]>([])
const busy = ref(false)
const error = ref('')
let request = 0

async function refresh(): Promise<void> {
  const current = ++request
  try {
    const rows = await api.invoke('history.list')
    if (current !== request) return
    entries.value = rows
    now.value = Date.now()
    error.value = ''
  } catch {
    error.value = '无法读取浏览记录，请稍后重试'
  }
}
const off = managed ? api.on('history-preview', data => {
  if (data.tab !== props.page.id) return
  window.clearInterval(animation)
  const query = data.query
  const showResults = () => {
    preview.value = data
    entries.value = data.items
  }
  if (keyword.value === query) return showResults()
  preview.value = undefined
  entries.value = []
  keyword.value = ''
  let length = 0
  animation = window.setInterval(() => {
    length += Math.max(1, Math.ceil(query.length / 12))
    keyword.value = query.slice(0, length)
    if (length >= query.length) {
      window.clearInterval(animation)
      showResults()
    }
  }, 25)
}) : api.on('history-changed', refresh)
const clock = window.setInterval(() => { now.value = Date.now() }, 15000)
onUnmounted(() => { off(); window.clearInterval(clock); window.clearInterval(animation) })
if (!managed) void refresh()

const range = computed(() => {
  if (period.value === 'custom') {
    const from = Date.parse(start.value)
    const to = Date.parse(end.value)
    return from <= to ? [from, to + 60000] : null
  }
  const from = period.value === 'today' ? new Date(now.value).setHours(0, 0, 0, 0)
    : period.value === 'all' ? 0 : now.value - Number(period.value) * 3600000
  return [from, Infinity]
})
const matches = computed(() => {
  if (managed) return entries.value
  if (!range.value) return []
  const [from, to] = range.value
  const q = keyword.value.trim().toLowerCase()
  return entries.value.filter(row => row.visitedAt >= from && row.visitedAt < to &&
    (!q || row.title.toLowerCase().includes(q) || row.url.toLowerCase().includes(q)))
})
watch([keyword, period, start, end], () => {
  pending.value = []
  limit.value = 100
})
function day(time: number): string {
  return new Date(time).toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' })
}
async function clear(): Promise<void> {
  if (managed || busy.value || !pending.value.length) return
  busy.value = true
  try {
    await api.invoke('history.clear', pending.value)
    pending.value = []
    await refresh()
  } catch {
    error.value = '清除失败，请重试'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section class="history-view" :data-history-id="page.id">
    <SideHeader title="浏览记录" :subtitle="managed ? 'AI 正在查看 · 只读' : '仅保存在本机，无痕页不记录'">
      <button class="icon-btn close-history" title="关闭浏览记录" aria-label="关闭浏览记录" @click="api.send('tabs.close', page.id)">
        <i class="fa-solid fa-xmark"></i>
      </button>
    </SideHeader>
    <div class="filters">
      <input v-model="keyword" :readonly="managed" type="search" aria-label="标题或网址包含" placeholder="标题或网址包含…" />
      <div v-if="managed" class="summary">
        <span v-if="preview">{{ entries.length ? '第 ' + (preview.offset + 1) + '–' + (preview.offset + entries.length) + ' 条' : '没有匹配的记录' }}</span>
        <span v-if="preview?.hasMore">还有更多记录</span>
      </div>
      <template v-else>
      <select v-model="period" aria-label="时间范围">
        <option value="all">全部时间</option>
        <option value="1">最近 1 小时</option>
        <option value="today">今天</option>
        <option value="168">最近 7 天</option>
        <option value="720">最近 30 天</option>
        <option value="custom">自定义时间</option>
      </select>
      <template v-if="period === 'custom'">
        <label>开始<input v-model="start" type="datetime-local" /></label>
        <label>结束<input v-model="end" type="datetime-local" /></label>
        <small v-if="!range">请选择起止时间，结束时间不能早于开始时间</small>
      </template>
      <div v-if="pending.length" class="confirm" role="alert">
        <strong>确认删除 {{ pending.length }} 条浏览记录？</strong>
        <p>删除后无法恢复。Cookie、下载和转写记录会保留。</p>
        <button class="btn" :disabled="busy" @click="pending = []">取消</button>
        <button class="btn remove confirm-delete" :disabled="busy" @click="clear">确认删除</button>
      </div>
      <div v-else class="summary">
        <span>{{ matches.length }} 条记录</span>
        <button class="btn remove clear-history" :disabled="!matches.length" @click="pending = matches.map(row => row.id)">
          {{ keyword.trim() || period !== 'all' ? '清除匹配记录' : '清除全部记录' }}
        </button>
      </div>
      </template>
      <span v-if="error" role="alert">{{ error }} <button class="btn" @click="refresh">刷新</button></span>
    </div>
    <div v-if="range" class="records">
      <p v-if="!managed && !matches.length">{{ entries.length ? '没有匹配的记录' : '暂无浏览记录' }}</p>
      <template v-for="(row, index) in matches.slice(0, limit)" :key="row.id">
        <h3 v-if="!index || day(matches[index - 1].visitedAt) !== day(row.visitedAt)">{{ day(row.visitedAt) }}</h3>
        <div class="visit" :data-visit-id="row.id">
          <time>{{ new Date(row.visitedAt).toTimeString().slice(0, 5) }}</time>
          <button class="open" :title="row.url" @click="api.send('history.visit', row.id)">
            <span>{{ row.title || row.url }}</span>
            <small>{{ row.url }}</small>
          </button>
          <button v-if="!managed" class="icon-btn remove" title="删除此条记录" :disabled="!!pending.length" @click="pending = [row.id]">
            <i class="fa-solid fa-xmark"></i>
          </button>
        </div>
      </template>
      <button v-if="matches.length > limit" class="btn" @click="limit += 100">显示更多</button>
    </div>
  </section>
</template>

<style scoped>
.history-view { display:flex; flex-direction:column; height:100%; max-width:960px; margin:auto;
  padding:clamp(8px, 2vw, 24px); overflow:auto; color:var(--text); }
.history-view :deep(.view-header) { background:transparent; border:0; align-items:center; }
.history-view :deep(h2) { font-size:22px; }
.history-view :deep(.subtitle) { margin-top:5px; }
.filters input[type=search] { padding:11px 14px; font-size:14px; border-radius:10px; }
.filters input:focus { outline:2px solid var(--accent); }
.visit .open { padding:12px 4px; font-size:14px; }
.visit time { min-width:42px; font-variant-numeric:tabular-nums; }
.records { flex:1; }
.records h3 { color:var(--accent); font-size:13px; margin:22px 0 8px; }
.visit { border-radius:6px; padding:0 8px; }
.filters { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; padding: 12px; border-bottom: 1px solid var(--border); }
input, select { min-width: 0; padding: 7px; color: var(--text); background: var(--input-bg); border: 1px solid var(--border); border-radius: 6px; }
.summary, .confirm, .filters label, .filters small { grid-column:1 / -1; }
label, .summary, .visit { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
label input { flex: 1; }
.remove, [role=alert] { color: var(--danger); }
.confirm { padding: 10px; background: var(--danger-soft); border-radius: 6px; }
.confirm-delete { margin-left: 8px; }
.records { overflow: auto; padding: 0 12px 12px; min-height: 96px; }
h3, time, small, p, .summary { font-size: 12px; color: var(--text-2); }
h3 { margin: 14px 0 6px; }
p { margin: 8px 0; }
.visit { border-bottom: 1px solid var(--border); }
.visit:hover { background: var(--hover); }
.open { flex: 1; min-width: 0; color: var(--text); text-align: left; padding: 9px 0; }
.open:hover { color: var(--accent); }
.open span, small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.open small { margin-top: 3px; }
</style>
