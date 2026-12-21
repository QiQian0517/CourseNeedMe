<script setup lang="ts">
import { computed, ref } from 'vue'
import type { DownloadAction, DownloadStatus, DownloadTask } from '@shared/types'
import { formatBytes, formatEta, formatSpeed } from '@shared/media'
import SideHeader from './SideHeader.vue'
import { checkTranscription, errorMessage, isActiveStatus, showTranscript, store, toast } from '../../store'

import SpeechRangePicker, {readRange,type RangeDraft} from './SpeechRangePicker.vue'
const api = window.api
const ranges=ref<Record<number,RangeDraft>>({})

type Filter = 'all' | 'active' | 'done' | 'failed'
interface RowAction {
  id: 'open' | 'folder' | 'transcribe' | DownloadAction
  icon: string
  label: string
}

const FILTERS: ReadonlyArray<{ id: Filter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'active', label: '进行中' },
  { id: 'done', label: '已完成' },
  { id: 'failed', label: '失败 / 已取消' }
]

const filter = ref<Filter>('all')

const isFailed = (task: DownloadTask): boolean => task.status === 'error' || task.status === 'cancelled'

const counts = computed(
  (): Record<Filter, number> => ({
    all: store.downloads.length,
    active: store.downloads.filter((task) => isActiveStatus(task.status)).length,
    done: store.downloads.filter((task) => task.status === 'completed').length,
    failed: store.downloads.filter(isFailed).length
  })
)

const tasks = computed(() => {
  const list = [...store.downloads].sort((a, b) => b.createdAt - a.createdAt)
  if (filter.value === 'active') return list.filter((task) => isActiveStatus(task.status))
  if (filter.value === 'done') return list.filter((task) => task.status === 'completed')
  if (filter.value === 'failed') return list.filter(isFailed)
  return list
})

const pausable = computed(() => store.downloads.filter((task) => task.canPause))
const resumable = computed(() => store.downloads.filter((task) => task.status === 'paused'))
const finishedCount = computed(() => counts.value.done + counts.value.failed)

/** 可以转写的已下载文件。 */
const MEDIA_FILE = /\.(mp4|mkv|webm|mov|avi|flv|ts|m4v|mp3|m4a|aac|wav|flac|ogg|opus)$/i

const STATUS_ICON: Record<DownloadStatus, string> = {
  queued: 'fa-clock',
  downloading: 'fa-arrow-down',
  processing: 'fa-layer-group',
  paused: 'fa-pause',
  completed: 'fa-circle-check',
  cancelled: 'fa-circle-xmark',
  error: 'fa-circle-exclamation'
}

function actionsOf(task: DownloadTask): RowAction[] {
  const remove: RowAction = { id: 'remove', icon: 'fa-trash-can', label: '移除记录' }
  switch (task.status) {
    case 'queued':
      return [{ id: 'cancel', icon: 'fa-xmark', label: '取消下载' }]
    case 'downloading':
      return [
        { id: 'pause', icon: 'fa-pause', label: '暂停' },
        { id: 'cancel', icon: 'fa-xmark', label: '取消下载' }
      ]
    case 'processing':
      return [{ id: 'cancel', icon: 'fa-xmark', label: '取消' }]
    case 'paused':
      return [
        { id: 'resume', icon: 'fa-play', label: '继续' },
        { id: 'cancel', icon: 'fa-xmark', label: '取消下载' }
      ]
    case 'completed':
      return [
        { id: 'open', icon: 'fa-play', label: '打开文件' },
        { id: 'folder', icon: 'fa-folder-open', label: '打开所在文件夹' },
        // 已经下载好的视频、音频可以直接转写，不用再取一遍。
        ...(task.files[0] && MEDIA_FILE.test(task.files[0]) ? [{ id: 'transcribe' as const, icon: 'fa-closed-captioning', label: '转写文字' }] : []),
        remove
      ]
    case 'cancelled':
      return [{ id: 'retry', icon: 'fa-rotate-right', label: '重新下载' }, remove]
    case 'error':
      return [
        ...(task.canResume ? [{ id: 'resume' as const, icon: 'fa-play', label: '从断点继续' }] : []),
        { id: 'retry', icon: 'fa-rotate-right', label: '重新下载' },
        remove
      ]
  }
}

const percentOf = (task: DownloadTask): number | null => (task.percent == null ? null : Math.max(0, Math.min(100, task.percent)))

/** 进度条右边的文字：百分比、速度、剩余时间。 */
function headline(task: DownloadTask): string {
  const percent = percentOf(task)
  const parts: string[] = []
  if (task.status === 'downloading' || task.status === 'processing' || task.status === 'paused') {
    if (percent != null) parts.push(`${percent < 10 ? percent.toFixed(1) : Math.round(percent)}%`)
  }
  if (task.status === 'downloading' && task.speed > 0) parts.push(formatSpeed(task.speed))
  if (task.eta != null) parts.push(`剩余 ${formatEta(task.eta)}`)
  return parts.join(' · ')
}

/** 第二行说明：分片进度、已接收大小、错误原因等。 */
function detail(task: DownloadTask): { text: string; level: 'error' | 'warn' | 'normal' } {
  if (task.error) return { text: task.error, level: 'error' }
  if (task.warning) return { text: task.warning, level: 'warn' }
  const parts: string[] = []
  if (task.detail && task.status !== 'completed') parts.push(task.detail)
  if (task.status === 'completed') {
    if (task.files.length > 1) parts.push(`共 ${task.files.length} 个文件`)
    parts.push(formatBytes(task.total ?? task.received))
  } else if (task.received > 0) {
    parts.push(`已接收 ${formatBytes(task.received)}`)
    if (task.total) parts.push(`/ ${formatBytes(task.total)}`)
  }
  return { text: parts.join('  '), level: 'normal' }
}

async function run(task: DownloadTask, action: RowAction): Promise<void> {
  try {
    switch (action.id) {
      case 'open':
        await api.invoke('downloads.openFile', task.id)
        return
      case 'folder':
        await api.invoke('downloads.showInFolder', task.id)
        return
      case 'transcribe': {
        if (!checkTranscription()) return
        const job = await api.invoke('transcribe.startDownload', task.id,readRange(ranges.value[task.id]))
        showTranscript(job.id)
        return
      }
      case 'pause':
      case 'resume':
      case 'cancel':
      case 'remove':
      case 'retry':
        await api.invoke('downloads.control', action.id, task.id)
    }
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

async function pauseAll(): Promise<void> {
  for (const task of pausable.value) await api.invoke('downloads.control', 'pause', task.id).catch(() => undefined)
}

async function resumeAll(): Promise<void> {
  for (const task of resumable.value) await api.invoke('downloads.control', 'resume', task.id).catch(() => undefined)
}

async function clearFinished(): Promise<void> {
  try {
    await api.invoke('downloads.clearFinished')
  } catch (err) {
    toast('error', errorMessage(err))
  }
}
</script>

<template>
  <section class="downloads-view">
    <SideHeader title="下载任务" :subtitle="store.settings?.downloadDir">
      <button v-if="pausable.length" class="btn" title="暂停所有进行中的任务" @click="pauseAll">
        <i class="fa-solid fa-pause"></i>
        全部暂停
      </button>
      <button v-if="resumable.length" class="btn" title="继续所有已暂停的任务" @click="resumeAll">
        <i class="fa-solid fa-play"></i>
        全部继续
      </button>
      <button v-if="finishedCount" class="icon-btn" title="清除已完成、失败和已取消的记录" @click="clearFinished">
        <i class="fa-solid fa-broom"></i>
      </button>
    </SideHeader>

    <div v-if="store.downloads.length" class="filters">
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

    <div class="list scroll-y">
      <article v-for="task in tasks" :key="task.id" class="row" :class="task.status">
        <div class="lead" :class="task.status">
          <img v-if="task.thumb" :src="task.thumb" alt="" />
          <i v-else class="fa-solid kind-icon" :class="STATUS_ICON[task.status]"></i>
          <span v-if="task.thumb" class="state"><i class="fa-solid" :class="STATUS_ICON[task.status]"></i></span>
        </div>

        <div class="body">
          <div class="line">
            <span class="name" :title="task.files.join('\n') || task.fileName">{{ task.fileName }}</span>
            <span v-if="headline(task)" class="headline">{{ headline(task) }}</span>
          </div>

          <div v-if="isActiveStatus(task.status)" class="progress" :class="{ indeterminate: percentOf(task) == null }">
            <i :style="{ width: percentOf(task) == null ? '100%' : `${percentOf(task)}%` }"></i>
          </div>

          <div class="line">
            <span class="detail" :class="detail(task).level" :title="detail(task).text">{{ detail(task).text }}</span>
            <span class="buttons">
              <button
                v-for="action in actionsOf(task)"
                :key="action.id"
                class="icon-btn"
                :class="{ accent: action.id === 'resume' || action.id === 'open' || action.id === 'retry', danger: action.id === 'cancel' }"
                :title="action.label"
                @click="run(task, action)"
              >
                <i class="fa-solid" :class="action.icon"></i>
              </button>
            </span>
          </div>
          <SpeechRangePicker v-if="task.status==='completed' && task.files[0] && MEDIA_FILE.test(task.files[0])" v-model="ranges[task.id]" />
        </div>
      </article>

      <div v-if="!tasks.length" class="empty">
        <span class="empty-icon"><i class="fa-solid fa-download"></i></span>
        <h3>{{ store.downloads.length ? '这个分类下没有任务' : '还没有下载任务' }}</h3>
        <p v-if="!store.downloads.length">在「当前页面视频」里点击下载按钮，任务会显示在这里。</p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.downloads-view {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}

.filters {
  flex: none;
  display: flex;
  gap: 2px;
  padding: 10px 12px 2px;
}

.list {
  flex: 1;
  min-height: 0;
  padding: 8px 12px 14px;
}

.row {
  display: flex;
  gap: 10px;
  padding: 8px;
  border-bottom: 1px solid var(--border);
}

.lead {
  position: relative;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 76px;
  height: 48px;
  overflow: hidden;
  border-radius: 6px;
  background: var(--hover);
  color: var(--text-3);
  font-size: 20px;
}

.lead img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.lead.downloading .kind-icon,
.lead.queued .kind-icon {
  color: var(--accent);
}

.lead.processing .kind-icon {
  color: var(--accent);
  animation: pulse 1.4s ease-in-out infinite;
}

.lead.completed .kind-icon {
  color: var(--success);
}

.lead.error .kind-icon {
  color: var(--danger);
}

.lead.cancelled .kind-icon {
  color: var(--text-3);
}

.state {
  position: absolute;
  right: 3px;
  bottom: 3px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: rgba(12, 16, 22, 0.74);
  color: #ffffff;
  font-size: 10px;
}

.body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 5px;
}

.line {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 600;
}

.row.error .name,
.row.cancelled .name {
  color: var(--text-2);
}

.headline {
  flex: none;
  color: var(--accent);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.progress {
  position: relative;
  height: 5px;
  overflow: hidden;
  border-radius: 3px;
  background: var(--hover);
}

.progress i {
  position: absolute;
  inset: 0 auto 0 0;
  border-radius: 3px;
  background: var(--accent);
  transition: width 0.3s ease;
}

.progress.indeterminate i {
  width: 38% !important;
  animation: slide 1.2s ease-in-out infinite;
}

.row.paused .progress i {
  background: var(--text-3);
}

.detail {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-3);
  font-size: 12px;
}

.detail.error {
  color: var(--danger);
}

.detail.warn {
  color: var(--warning);
}

.buttons {
  flex: none;
  display: flex;
  gap: 2px;
}

.buttons .icon-btn {
  width: 26px;
  height: 26px;
  font-size: 12px;
}

.buttons .icon-btn.accent {
  color: var(--accent);
}

.buttons .icon-btn.danger:hover {
  background: var(--danger-soft);
  color: var(--danger);
}

.empty {
  max-width: 300px;
  margin: 60px auto 0;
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
  font-size: 24px;
}

.empty h3 {
  margin: 0 0 6px;
  color: var(--text);
  font-size: 15px;
}

.empty p {
  margin: 0;
}
</style>
