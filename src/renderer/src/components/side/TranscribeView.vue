<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { TranscriptFormat, TranscribeJob, TranscribeJobInfo, TranscribeModelId, TranscribeLanguage, TranscribeStatus } from '@shared/types'
import { formatBytes } from '@shared/media'
import SideHeader from './SideHeader.vue'
import { checkTranscription, errorMessage, showTranscript, store, toast, transcriptRequest } from '../../store'

import SpeechRangePicker, {readRange,type RangeDraft} from './SpeechRangePicker.vue'
import { searchTranscript } from '@shared/transcriptSearch'
const api = window.api
const rangeDraft=ref<RangeDraft>()

const state = computed(() => store.transcribe)
const isActive = (status: TranscribeStatus): boolean => status === 'waiting' || status === 'running'
const finishedCount = computed(() => state.value.jobs.filter((job) => !isActive(job.status)).length)
const selectedModel = computed(() => state.value.models.find((model) => model.id === state.value.selectedModel))
/** Whisper 不会自己判断语言，得由用户指定；SenseVoice 不需要。 */
const isWhisper = computed(() => state.value.selectedModel.startsWith('whisper'))
const LANGUAGES: ReadonlyArray<{ id: TranscribeLanguage; label: string }> = [
  { id: 'zh', label: '中文' },
  { id: 'en', label: '英语' },
  { id: 'yue', label: '粤语' },
  { id: 'ja', label: '日语' },
  { id: 'ko', label: '韩语' },
  { id: 'de', label: '德语' },
  { id: 'fr', label: '法语' },
  { id: 'es', label: '西班牙语' },
  { id: 'ru', label: '俄语' }
]

/** 正在查看的那条记录（带逐句内容）。 */
const current = ref<TranscribeJob | null>(null)
const search = ref('')
const related = ref(true)
const filtered=computed(()=>{
  const segments=current.value?.segments??[]
  if(!search.value.trim())return segments
  return searchTranscript(segments,{
    queries:search.value.trim().split(/[\s,，、]+/).slice(0,32),context:0,topic:related.value,
    start:0,offset:0,limit:segments.length
  }).part
})
watch(()=>current.value?.id,()=>{search.value=''})
watch([search,related],()=>{if(listEl.value)listEl.value.scrollTop=0})
const listEl = ref<HTMLElement | null>(null)
/** 用户没有往上翻的时候，新内容出来自动滚到底部。 */
let stickToBottom = true

const STATUS_ICON: Record<TranscribeStatus, string> = {
  waiting: 'fa-clock',
  running: 'fa-spinner',
  done: 'fa-closed-captioning',
  error: 'fa-circle-exclamation',
  cancelled: 'fa-ban'
}

const STATUS_TEXT: Record<TranscribeStatus, string> = {
  waiting: '等待中',
  running: '转写中',
  done: '已完成',
  error: '出错',
  cancelled: '已取消'
}

function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds))
  const minute = Math.floor(whole / 60)
  const second = String(whole % 60).padStart(2, '0')
  return minute >= 60 ? `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, '0')}:${second}` : `${minute}:${second}`
}

function when(time: number): string {
  return new Date(time).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function modelName(id: string): string {
  return state.value.models.find((model) => model.id === id)?.label ?? id
}

/** 列表里每条记录下面的一行说明。 */
function summary(job: TranscribeJobInfo): { text: string; level: 'normal' | 'error' } {
  if (job.status === 'error') return { text: job.error ?? '转写失败', level: 'error' }
  if (job.status === 'cancelled') {
    return { text: job.segmentCount ? `已取消，保留了已识别的 ${job.segmentCount} 句` : '已取消', level: 'normal' }
  }
  if (job.status === 'done') return { text: `${clock(job.duration)} · ${job.segmentCount} 句 · ${modelName(job.model)}`, level: 'normal' }
  const parts = [job.detail ?? STATUS_TEXT[job.status]]
  if (job.percent != null) parts.push(`${Math.round(job.percent)}%`)
  else if (job.status === 'running' && job.duration > 0) parts.push(`已识别 ${clock(job.duration)}`)
  return { text: parts.join(' · '), level: 'normal' }
}

function barWidth(job: TranscribeJobInfo): string {
  return job.percent == null ? '100%' : `${Math.max(0, Math.min(100, job.percent))}%`
}

async function open(id: string): Promise<void> {
  try {
    const job = await api.invoke('transcribe.load', id)
    if (!job) return
    stickToBottom = true
    current.value = job
    await scrollToBottom()
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

function back(): void {
  current.value = null
}

const nearBottom = (): boolean => {
  const el = listEl.value
  return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 48
}

function onScroll(): void {
  stickToBottom = nearBottom()
}

async function scrollToBottom(): Promise<void> {
  await nextTick()
  const el = listEl.value
  if (el && stickToBottom) el.scrollTop = el.scrollHeight
}

// 别的地方（视频卡片、下载列表）发来的「打开这一条」的请求。
watch(
  transcriptRequest,
  (request) => {
    if (request?.id) open(request.id)
  },
  { immediate: true }
)

const offJob = api.on('transcribe.job', (job) => {
  if (current.value?.id !== job.id) return
  stickToBottom = nearBottom()
  current.value = job
  void scrollToBottom()
})
const offState = api.on('transcribe', () => {
  // 正在查看的记录被删掉了就回到列表。
  if (current.value && !state.value.jobs.some((job) => job.id === current.value?.id)) current.value = null
})
onBeforeUnmount(() => {
  offJob()
  offState()
})

const currentActive = computed(() => !!current.value && isActive(current.value.status))
const meta = computed(() => {
  const job = current.value
  if (!job) return ''
  const parts = [STATUS_TEXT[job.status], modelName(job.model)]
  if (job.segments.length) parts.push(`${clock(job.duration)}，${job.segments.length} 句`)
  return parts.join(' · ')
})

async function control(action: 'cancel' | 'retry' | 'remove', id: string): Promise<void> {
  try {
    await api.invoke('transcribe.control', action, id)
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

function cancel(event: Event, id: string): void {
  event.stopPropagation()
  void control('cancel', id)
}

function retry(event: Event, id: string): void {
  event.stopPropagation()
  void control('retry', id)
}

function remove(event: Event, id: string): void {
  event.stopPropagation()
  void control('remove', id)
}

async function selectModel(event: Event): Promise<void> {
  const id = (event.target as HTMLSelectElement).value as TranscribeModelId
  try {
    await api.invoke('transcribe.selectModel', id)
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

async function selectLanguage(event: Event): Promise<void> {
  const language = (event.target as HTMLSelectElement).value as TranscribeLanguage
  try {
    await api.invoke('transcribe.selectLanguage', language)
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

async function pickFile(): Promise<void> {
  try {
    if (!checkTranscription()) return
    const job = await api.invoke('transcribe.pickFile',readRange(rangeDraft.value))
    if (job) showTranscript(job.id)
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

async function clearFinished(): Promise<void> {
  try {
    await api.invoke('transcribe.clearFinished')
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

function fullText(): string {
  return (current.value?.segments ?? []).map((segment) => segment.text).join('\n')
}

async function copyAll(): Promise<void> {
  try {
    await navigator.clipboard.writeText(fullText())
    toast('success', '已复制全文')
  } catch {
    toast('error', '复制失败')
  }
}

async function exportAs(format: TranscriptFormat): Promise<void> {
  if (!current.value) return
  try {
    const file = await api.invoke('transcribe.exportFile', current.value.id, format)
    if (file) toast('success', `已导出到 ${file.split(/[\\/]/).pop()}`)
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

</script>

<template>
  <section class="transcribe-view">
    <SideHeader title="转写" subtitle="把视频和音频里的话转成文字">
      <button
        v-if="finishedCount"
        class="icon-btn"
        title="清除已完成的记录"
        @click="clearFinished"
      >
        <i class="fa-solid fa-broom"></i>
      </button>
      <button class="btn btn-pick" title="转写一个本地视频或音频文件" @click="pickFile">
        <i class="fa-solid fa-folder-open"></i>转写文件
      </button>
    </SideHeader>

    <div class="model-bar">
      <label class="row">
        <span class="label">识别模型</span>
        <select class="select model-select" :value="state.selectedModel" title="在本机运行的语音识别模型" @change="selectModel">
          <option v-for="model in state.models" :key="model.id" :value="model.id">
            {{ model.label }}（{{ formatBytes(model.sizeBytes) }}）{{ model.ready ? '' : '· 需下载' }}
          </option>
        </select>
      </label>
      <label v-if="isWhisper" class="row language-row">
        <span class="label">语言</span>
        <select class="select model-select language-select" :value="state.language" title="Whisper 不会自己判断语言，需要指定视频里说的是哪一种" @change="selectLanguage">
          <option v-for="item in LANGUAGES" :key="item.id" :value="item.id">{{ item.label }}</option>
        </select>
      </label>
      <SpeechRangePicker v-model="rangeDraft" />
      <p v-if="!selectedModel?.ready || !state.canDecode" class="note warning">
        <i class="fa-solid fa-circle-info"></i>
        {{ !selectedModel?.ready ? '请先在拓展 → 视频理解中下载所选模型。' : state.decoder ? '识别引擎未加载。' : '请先配置 FFmpeg。' }}
        <button class="text-btn" @click="checkTranscription">前往设置</button>
      </p>
      <p v-else-if="selectedModel" class="note">
        {{ selectedModel.hint }}<span v-if="state.decoder" class="decoder">· {{ state.decoder }}</span>
      </p>
    </div>

    <div v-if="current" class="result">
      <div class="result-bar">
        <button class="icon-btn" title="返回列表" @click="back"><i class="fa-solid fa-arrow-left"></i></button>
        <div class="heading">
          <span class="title" :title="current.title">{{ current.title }}</span>
          <span class="meta">{{ meta }}</span>
        </div>
        <template v-if="currentActive">
          <button class="btn" title="停止转写，已识别的内容会保留" @click="control('cancel', current.id)">
            <i class="fa-solid fa-stop"></i>停止
          </button>
        </template>
        <template v-else-if="current.segments.length">
          <button class="icon-btn" title="复制全文" @click="copyAll"><i class="fa-solid fa-copy"></i></button>
          <button class="btn" title="导出为带时间戳的文本" @click="exportAs('txt')">TXT</button>
          <button class="btn" title="导出为字幕文件" @click="exportAs('srt')">SRT</button>
        </template>
      </div>

      <div v-if="current.error || current.status==='cancelled'" class="alert">
        <i class="fa-solid fa-triangle-exclamation"></i>
        <span>{{ current.error || '转写已停止' }}
          <template v-if="current.missing?.length">
            · 已保留 {{ current.segments.length }} 句。待补
            {{ current.missing.slice(0,3).map(s => clock(s.start)+'–'+(s.end==null?'结尾':clock(s.end))).join('、') }}
            {{ current.missing.length>3?'等 '+current.missing.length+' 段':'' }}
          </template>
        </span>
        <button class="text-btn" @click="control('retry', current.id)">{{ current.covered?.length?'补齐缺段':'重试' }}</button>
      </div>

      <div v-if="currentActive" class="live">
        <div class="progress" :class="{ indeterminate: current.percent == null }">
          <i :style="{ width: barWidth(current) }"></i>
        </div>
        <span class="live-text">{{ summary(current).text }}</span>
      </div>

      <div v-if="current.segments.length" class="find-text">
        <input type="search" v-model="search" maxlength="200" placeholder="搜索转写，多词用空格分隔" aria-label="搜索转写">
        <label title="展开课程相关词，并保留转折和上下文"><input type="checkbox" v-model="related"> 相关句</label>
      </div>
      <div ref="listEl" class="segments scroll-y" @scroll="onScroll">
        <div v-if="search.trim() && !filtered.length" class="empty">未找到匹配的句子</div>
        <div v-for="(segment, index) in filtered" :key="index" class="segment">
          <span class="time">{{ clock(segment.start) }}</span>
          <span class="text">{{ segment.text }}</span>
        </div>
        <div v-if="currentActive" class="pending"><i class="fa-solid fa-ellipsis pulse"></i></div>
        <div v-else-if="!current.segments.length && !current.error" class="empty">
          {{ current.status === 'cancelled' ? '停止时还没有识别出内容。' : '没有识别出语音内容。' }}
        </div>
      </div>
    </div>

    <div v-else class="list scroll-y">
      <article
        v-for="job in state.jobs"
        :key="job.id"
        class="job"
        :class="job.status"
        :data-id="job.id"
        @click="open(job.id)"
      >
        <div class="lead"><i class="fa-solid" :class="[STATUS_ICON[job.status], { spin: job.status === 'running' }]"></i></div>
        <div class="body">
          <div class="line">
            <span class="title" :title="job.source">{{ job.title }}</span>
            <span class="when">{{ when(job.createdAt) }}</span>
          </div>
          <div v-if="isActive(job.status)" class="progress" :class="{ indeterminate: job.percent == null }">
            <i :style="{ width: barWidth(job) }"></i>
          </div>
          <div class="line">
            <span class="detail" :class="summary(job).level">{{ summary(job).text }}</span>
            <span class="buttons">
              <button
                v-if="isActive(job.status)"
                class="icon-btn"
                :title="job.status === 'running' ? '停止转写' : '取消'"
                @click="cancel($event, job.id)"
              >
                <i class="fa-solid" :class="job.status === 'running' ? 'fa-stop' : 'fa-xmark'"></i>
              </button>
              <button
                v-if="job.status === 'error' || job.status === 'cancelled'"
                class="icon-btn accent"
                title="重新转写"
                @click="retry($event, job.id)"
              >
                <i class="fa-solid fa-rotate-right"></i>
              </button>
              <button class="icon-btn" title="删除这条记录" @click="remove($event, job.id)">
                <i class="fa-solid fa-trash-can"></i>
              </button>
            </span>
          </div>
        </div>
      </article>

      <div v-if="!state.jobs.length" class="empty-state">
        <span class="empty-icon"><i class="fa-solid fa-closed-captioning"></i></span>
        <h3>把视频里的话转成文字</h3>
        <p>在网页右侧的视频列表里点「转写」，或者选择一个本地的视频、音频文件。视频不会被保存到硬盘，识别在本机完成。</p>
        <button class="btn btn-primary" @click="pickFile">
          <i class="fa-solid fa-folder-open"></i>选择文件
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.transcribe-view {
  display: flex;
  flex-direction: column;
  min-height: 0;
  height: 100%;
}

.btn-pick {
  padding: 0 10px;
}

/* ---------- 模型 ---------- */

.model-bar {
  flex: none;
  padding: 8px 12px 9px;
  border-bottom: 1px solid var(--border);
  background: var(--panel-head-bg);
}

.model-bar .row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.model-bar .label {
  flex: none;
  color: var(--text-2);
  font-size: 12px;
}

.language-row {
  margin-top: 6px;
}

.model-select {
  flex: 1;
  min-width: 0;
  max-width: none;
  width: 100%;
}

.note {
  margin: 7px 0 0;
  color: var(--text-3);
  font-size: 12px;
  line-height: 1.5;
}

.note .decoder {
  margin-left: 6px;
}

.note.warning {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 7px 9px;
  border-radius: var(--radius-sm);
  background: var(--warning-soft);
  color: var(--warning);
}

.note.warning i {
  margin-top: 3px;
}

.progress {
  position: relative;
  height: 5px;
  margin-top: 8px;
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

/* 总量未知时让进度条来回滑动。 */
.progress.indeterminate i {
  width: 38% !important;
  animation: slide 1.2s ease-in-out infinite;
}

/* ---------- 列表 ---------- */

.list {
  flex: 1;
  min-height: 0;
  padding: 4px 8px 14px;
}

.job {
  display: flex;
  gap: 10px;
  padding: 9px 6px;
  border-bottom: 1px solid var(--border);
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.job:hover {
  background: var(--card-hover);
}

.lead {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: var(--hover);
  color: var(--text-3);
  font-size: 15px;
}

.job.running .lead {
  background: var(--accent-soft);
  color: var(--accent);
}

.job.done .lead {
  background: var(--success-soft);
  color: var(--success);
}

.job.error .lead {
  background: var(--danger-soft);
  color: var(--danger);
}

.body {
  flex: 1;
  min-width: 0;
}

.line {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 600;
}

.when {
  flex: none;
  color: var(--text-3);
  font-size: 11.5px;
}

.detail {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin-top: 3px;
  color: var(--text-3);
  font-size: 12px;
}

.detail.error {
  color: var(--danger);
}

.buttons {
  display: flex;
  flex: none;
  gap: 0;
}

.buttons .icon-btn {
  width: 26px;
  height: 26px;
  font-size: 12px;
}

.buttons .icon-btn.accent {
  color: var(--accent);
}

.empty-state {
  max-width: 320px;
  margin: 60px auto 0;
  padding: 0 16px;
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

.empty-state h3 {
  margin: 0 0 6px;
  color: var(--text);
  font-size: 15px;
}

.empty-state p {
  margin: 0 0 14px;
}

/* ---------- 结果 ---------- */

.result {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.result-bar {
  display: flex;
  align-items: center;
  flex: none;
  gap: 6px;
  padding: 6px 10px 6px 6px;
  border-bottom: 1px solid var(--border);
}

.heading {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  margin-right: 4px;
}

.heading .title {
  font-size: 13px;
}

.meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-3);
  font-size: 11.5px;
}

.alert {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  flex: none;
  margin: 8px 12px 0;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12.5px;
}

.alert i {
  margin-top: 3px;
}

.alert span {
  flex: 1;
  min-width: 0;
}

.live {
  flex: none;
  padding: 8px 12px 2px;
}

.live-text {
  display: block;
  margin-top: 5px;
  color: var(--text-3);
  font-size: 12px;
}

.find-text { display:flex; align-items:center; gap:8px; padding:8px 12px 0; color:var(--text-2); font-size:12px }
.find-text input[type=search] { flex:1; min-width:0; padding:6px 8px; background:var(--panel-head-bg); border:1px solid var(--border); border-radius:6px; user-select:text; color:var(--text) }
.find-text label { display:flex; align-items:center; white-space:nowrap; cursor:pointer }
.segments {
  flex: 1;
  min-height: 0;
  padding: 6px 12px 16px;
  user-select: text;
}

.segment {
  display: flex;
  gap: 8px;
  padding: 4px 2px;
  line-height: 1.7;
}

.time {
  flex: none;
  padding-top: 3px;
  color: var(--text-3);
  font-family: var(--mono);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

.text {
  flex: 1;
  min-width: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.pending {
  padding: 6px 2px;
  color: var(--text-3);
  font-size: 16px;
  text-align: center;
}

.empty {
  padding: 40px 16px;
  color: var(--text-3);
  text-align: center;
}
</style>
