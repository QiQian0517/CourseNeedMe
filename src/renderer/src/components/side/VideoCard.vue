<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import type { VideoItem, VideoKind } from '@shared/types'
import { FILE_NAME_MAX, formatBytes, formatClock, formatSpeed, hostOf } from '@shared/media'
import { checkTranscription, errorMessage, setView, showTranscript, store, taskForVideo, toast, transcriptionForVideo } from '../../store'

const props = defineProps<{ item: VideoItem }>()
import SpeechRangePicker, {readRange,type RangeDraft} from './SpeechRangePicker.vue'
const api = window.api
const rangeDraft=ref<RangeDraft>()

/* ---------------------------------- 下载 ---------------------------------- */

const quality = ref('')
watch(
  () => props.item.id,
  () => {
    quality.value = ''
  }
)

const task = computed(() => taskForVideo(props.item.id))
const downloadable = computed(() => !props.item.drm && !props.item.stale && !task.value)

const downloadTitle = computed((): string => {
  if (props.item.drm) return '受 DRM 保护，无法下载'
  if (props.item.stale) return '播放地址已过期：请在页面上重新播放一次'
  if (task.value) return '已在下载队列中'
  return '下载到下载文件夹'
})

async function download(): Promise<void> {
  try {
    await api.invoke('downloads.add', props.item.id, { qualityId: quality.value || null, name: props.item.name })
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

/* ---------------------------------- 转写 ---------------------------------- */

const transcribing = computed(() => transcriptionForVideo(props.item.url))
const canTranscribe = computed(() => !props.item.drm && !transcribing.value)

const transcribeTitle = computed((): string => {
  if (props.item.drm) return '受 DRM 保护，没法转写'
  if (transcribing.value) return '这个视频正在转写'
  if (!store.transcribe.canDecode) return '打开视频理解设置，准备本地转写'
  return '把这个视频里的话转成文字（在本机识别，不保存视频）'
})

async function transcribe(): Promise<void> {
  try {
    if (!checkTranscription()) return
    const job = await api.invoke('transcribe.startVideo', props.item.id,readRange(rangeDraft.value))
    showTranscript(job.id)
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

async function copyLink(): Promise<void> {
  try {
    await navigator.clipboard.writeText(props.item.url)
    toast('success', '已复制视频地址')
  } catch {
    toast('error', '复制失败')
  }
}

/* ---------------------------------- 展示 ---------------------------------- */

const KIND_BADGE: Record<VideoKind, string> = { file: '', hls: 'HLS', dash: 'DASH', segment: '分片' }
const KIND_ICON: Record<VideoKind, string> = {
  file: 'fa-file-video',
  hls: 'fa-signal',
  dash: 'fa-diagram-project',
  segment: 'fa-layer-group'
}

const kindBadge = computed(() => KIND_BADGE[props.item.kind] || (props.item.ext || 'mp4').toUpperCase())

/** 保存时会追加的扩展名（ffmpeg 处理后可能变为 mp4）。 */
const extHint = computed(
  () => `.${props.item.kind === 'file' || props.item.kind === 'hls' ? props.item.ext || 'mp4' : 'mp4'}`
)

const meta = computed((): string[] => {
  const item = props.item
  const parts: string[] = []
  if (item.width && item.height) parts.push(`${item.width}×${item.height}`)
  else if (item.qualities[0]?.height) parts.push(`最高 ${item.qualities[0].height}p`)
  if (item.size) parts.push(formatBytes(item.size))
  else if (item.estimatedSize) parts.push(`约 ${formatBytes(item.estimatedSize)}`)
  if (item.kind === 'hls') parts.push(item.ext === 'ts' ? 'TS 封装' : 'fMP4')
  return parts
})

const note = computed((): { level: 'danger' | 'warn' | 'info'; text: string } | null => {
  const item = props.item
  if (item.drm) return { level: 'danger', text: '受 DRM 保护，无法下载' }
  if (item.stale) return { level: 'warn', text: '播放地址已过期：在页面上重新播放一次，这里会换成新地址，失败的任务就能继续' }
  if (item.error) return { level: 'warn', text: `解析播放列表失败：${item.error}` }
  if (item.kind === 'segment') return { level: 'info', text: '播放器直接请求的媒体分片，通常不含音轨' }
  if (item.hasAudio && !store.ffmpeg.path) {
    return { level: 'info', text: '音视频分离的流：未配置 ffmpeg，将分别保存为两个文件' }
  }
  return null
})

const NOTE_ICON = { danger: 'fa-shield-halved', warn: 'fa-triangle-exclamation', info: 'fa-circle-info' }

/** 卡片底部显示的下载进度。 */
const progress = computed(() => {
  const current = task.value
  if (!current) return null
  const percent = current.percent == null ? null : Math.max(0, Math.min(100, current.percent))
  let text: string
  switch (current.status) {
    case 'queued':
      text = '等待下载'
      break
    case 'processing':
      text = current.detail ?? '正在处理'
      break
    default:
      text = current.percent == null ? '正在下载' : `下载中 ${percent?.toFixed(1)}%`
  }
  const speed = current.status === 'downloading' ? formatSpeed(current.speed) : ''
  return { percent, text: speed ? `${text} · ${speed}` : text, indeterminate: current.status === 'downloading' && percent == null }
})

/* --------------------------------- 重命名 --------------------------------- */

const INVALID_CHARS = /[\\/:*?"<>|]/g
const editing = ref(false)
const draft = ref('')
const nameInput = ref<HTMLInputElement | null>(null)

function startRename(): void {
  draft.value = props.item.name
  editing.value = true
  void nextTick(() => {
    nameInput.value?.focus()
    nameInput.value?.select()
  })
}

function cancelRename(): void {
  editing.value = false
}

/** 确认修改：去掉文件名里的非法字符；内容为空视为放弃修改。 */
async function commitRename(): Promise<void> {
  if (!editing.value) return
  editing.value = false
  const value = Array.from(draft.value.replace(INVALID_CHARS, ' ').replace(/\s+/g, ' ').trim())
    .slice(0, FILE_NAME_MAX)
    .join('')
  if (!value || value === props.item.name) return
  try {
    await api.invoke('videos.rename', props.item.id, value)
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

async function resetName(): Promise<void> {
  try {
    await api.invoke('videos.rename', props.item.id, '')
  } catch (err) {
    toast('error', errorMessage(err))
  }
}
</script>

<template>
  <article class="card" :class="{ busy: !!task }" :data-id="item.id">
    <div
      class="thumb"
      :class="{ playable: item.kind === 'file' || item.kind === 'segment' }"
      :title="item.kind === 'file' || item.kind === 'segment' ? '在新标签页中打开' : ''"
      @click="(item.kind === 'file' || item.kind === 'segment') && api.send('tabs.create', item.url)"
    >
      <img v-if="item.thumb" :src="item.thumb" alt="" />
      <div v-else class="thumb-blank">
        <i class="fa-solid" :class="KIND_ICON[item.kind]"></i>
      </div>
      <span class="badge kind" :class="item.kind">{{ kindBadge }}</span>
      <span v-if="item.duration" class="badge duration"><i class="fa-solid fa-clock"></i>{{ formatClock(item.duration) }}</span>
      <span v-if="item.kind === 'file' || item.kind === 'segment'" class="open-hint">
        <i class="fa-solid fa-play"></i>
      </span>
    </div>

    <div class="content">
      <div class="name-row">
        <template v-if="editing">
          <input
            ref="nameInput"
            v-model="draft"
            class="name-input"
            maxlength="200"
            spellcheck="false"
            placeholder="输入文件名"
            @keydown.enter.prevent="commitRename"
            @keydown.esc.prevent="cancelRename"
            @blur="commitRename"
          />
          <span class="ext">{{ extHint }}</span>
          <button class="mini-btn on" title="取消重命名" @mousedown.prevent="cancelRename">
            <i class="fa-solid fa-xmark"></i>
          </button>
        </template>
        <template v-else>
          <button class="name" :title="`${item.name}\n点击重命名`" @click="startRename">{{ item.name }}</button>
          <span class="ext">{{ extHint }}</span>
          <button class="mini-btn" :class="{ on: item.customNamed }" title="重命名" @click="startRename">
            <i class="fa-solid fa-pen"></i>
          </button>
          <button v-if="item.customNamed" class="mini-btn" :title="`恢复默认文件名：${item.defaultName}`" @click="resetName">
            <i class="fa-solid fa-rotate-left"></i>
          </button>
        </template>
      </div>

      <div class="meta">
        <span v-for="part in meta" :key="part">{{ part }}</span>
        <span class="host" :title="item.url">{{ hostOf(item.url) }}</span>
        <i v-if="item.probing" class="fa-solid fa-spinner spin probing" title="正在解析播放列表"></i>
      </div>

      <select v-if="item.qualities.length > 1" v-model="quality" class="select quality" title="清晰度">
        <option value="">自动（最高画质）</option>
        <option v-for="entry in item.qualities" :key="entry.id" :value="entry.id">{{ entry.label }}</option>
      </select>

      <p v-if="note" class="note" :class="note.level">
        <i class="fa-solid" :class="NOTE_ICON[note.level]"></i>
        <span>{{ note.text }}</span>
      </p>

      <SpeechRangePicker v-if="!item.drm" v-model="rangeDraft" />
      <div class="actions">
        <button class="btn btn-primary" :disabled="!downloadable" :title="downloadTitle" @click="download">
          <i class="fa-solid fa-download"></i>
          下载视频
        </button>
        <button
          class="btn btn-primary btn-transcribe"
          :class="{ 'is-on': transcribing, spin: transcribing && transcribing.status === 'running' }"
          :disabled="!canTranscribe"
          :title="transcribeTitle"
          @click="transcribe"
        >
          <i class="fa-solid fa-closed-captioning"></i>
          转为文字
        </button>
        <button class="icon-btn" title="复制视频地址" @click="copyLink">
          <i class="fa-solid fa-link"></i>
        </button>
        <button
          v-if="item.kind === 'file' || item.kind === 'segment'"
          class="icon-btn"
          title="在新标签页中打开"
          @click="api.send('tabs.create', item.url)"
        >
          <i class="fa-solid fa-arrow-up-right-from-square"></i>
        </button>
      </div>
    </div>

    <div v-if="progress" class="task">
      <div class="progress" :class="{ indeterminate: progress.indeterminate }">
        <i :style="{ width: progress.percent == null ? '100%' : `${progress.percent}%` }"></i>
      </div>
      <span class="task-text">{{ progress.text }}</span>
      <button class="text-btn" @click="setView('downloads', { forceOpen: true })">查看</button>
    </div>
  </article>
</template>

<style scoped>
.card {
  flex: none;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--card-bg);
  transition: border-color 0.12s;
}

.card:hover {
  border-color: var(--border-strong);
}

.card.busy {
  border-color: var(--accent);
}

/* ---------- 缩略图 ---------- */

.thumb {
  position: relative;
  aspect-ratio: 16 / 9;
  overflow: hidden;
  border-radius: 6px;
  background: var(--hover);
}

.thumb.playable {
  cursor: pointer;
}

.thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.thumb-blank {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  color: var(--text-3);
  font-size: 30px;
}

.badge {
  position: absolute;
  height: 20px;
  padding: 0 6px;
  border-radius: 4px;
  background: rgba(12, 16, 22, 0.72);
  color: #ffffff;
  font-size: 11px;
  font-weight: 600;
  line-height: 20px;
}

.badge.kind {
  left: 6px;
  bottom: 6px;
  letter-spacing: 0.02em;
}

.badge.kind.hls,
.badge.kind.dash,
.badge.kind.segment {
  background: rgba(37, 99, 235, 0.9);
}

.badge.duration {
  right: 6px;
  bottom: 6px;
  font-variant-numeric: tabular-nums;
}

.badge.duration i {
  margin-right: 4px;
  font-size: 10px;
}

.open-hint {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #ffffff;
  font-size: 22px;
  opacity: 0;
  background: rgba(0, 0, 0, 0.28);
  transition: opacity 0.15s;
}

.open-hint i {
  filter: drop-shadow(0 1px 4px rgba(0, 0, 0, 0.6));
}

.thumb.playable:hover .open-hint {
  opacity: 1;
}

/* ---------- 内容 ---------- */

.content {
  padding: 9px 2px 0;
}

.name-row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
  color: var(--text);
  font-size: 13.5px;
  font-weight: 600;
  border-radius: 4px;
}

.name:hover {
  color: var(--accent);
}

.name-input {
  flex: 1;
  min-width: 0;
  height: 26px;
  padding: 0 6px;
  border: 1px solid var(--accent);
  border-radius: 4px;
  outline: none;
  background: var(--input-bg);
  color: var(--text);
  font-size: 13.5px;
  font-weight: 600;
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.ext {
  flex: none;
  color: var(--text-3);
  font-size: 12.5px;
  font-weight: 600;
}

.mini-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 24px;
  height: 24px;
  border-radius: 5px;
  color: var(--text-3);
  font-size: 12px;
  opacity: 0;
  transition:
    opacity 0.12s,
    background-color 0.12s,
    color 0.12s;
}

.card:hover .mini-btn,
.name-row:hover .mini-btn,
.mini-btn.on,
.mini-btn:focus-visible {
  opacity: 1;
}

.mini-btn:hover {
  background: var(--hover);
  color: var(--text);
}

.mini-btn.on {
  color: var(--accent);
}

.meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px 0;
  margin-top: 2px;
  color: var(--text-2);
  font-size: 12px;
}

.meta > span:not(.host) {
  white-space: nowrap;
}

.meta > span:not(.host)::after {
  content: '·';
  margin: 0 6px;
  color: var(--text-3);
}

.host {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-3);
}

.probing {
  margin-left: 8px;
  color: var(--text-3);
  font-size: 11px;
}

.quality {
  display: block;
  max-width: 100%;
  margin-top: 8px;
  font-size: 12.5px;
}

.note {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: 8px 0 0;
  padding: 6px 8px;
  border-radius: 6px;
  font-size: 12px;
  line-height: 1.5;
}

.note i {
  margin-top: 2px;
}

.note.danger {
  background: var(--danger-soft);
  color: var(--danger);
}

.note.warn {
  background: var(--warning-soft);
  color: var(--warning);
}

.note.info {
  background: var(--accent-soft);
  color: var(--text-2);
}

.actions {
  container-type: inline-size;
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 9px;
}

.actions .btn {
  flex: 1 1 0;
  min-width: 0;
  padding: 0 4px;
}

@container (max-width: 265px) {
  .actions .btn i { display: none; }
  .actions .btn { font-size: 12px; }
}

/* ---------- 下载进度 ---------- */

.task {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
}

.progress {
  position: relative;
  flex: 1;
  height: 6px;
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

/* 进度未知时（流任务刚开始）让进度条来回滑动。 */
.progress.indeterminate i {
  width: 38% !important;
  animation: slide 1.2s ease-in-out infinite;
}

.task-text {
  flex: none;
  color: var(--text-2);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.task .text-btn {
  flex: none;
  font-size: 12px;
}
</style>
