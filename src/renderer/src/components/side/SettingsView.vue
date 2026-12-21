<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue'
import { formatBytes } from '@shared/media'
import type { SearchEngine, TranscribeModelId } from '@shared/types'
import SideHeader from './SideHeader.vue'
import { decoderInstall, errorMessage, store, toast, updateSettings } from '../../store'

const api = window.api
const sites = ref<Array<{ id: number; origin: string; username: string }>>([])
const removing = ref<number | null>(null)
async function refreshSites(): Promise<void> {
  try { sites.value = await api.invoke('password.list') }
  catch { toast('error', '无法读取密码列表') }
}
async function forget(id: number): Promise<void> {
  try {
    await api.invoke('password.remove', id)
    removing.value = null
  } catch { toast('error', '删除失败') }
}
onUnmounted(api.on('password-changed', refreshSites))
void refreshSites()
const selected = computed(() => store.transcribe.models.find(m => m.id === store.transcribe.selectedModel))

async function installDecoder(): Promise<void> {
  decoderInstall.error = ''
  decoderInstall.total = decoderInstall.received = 0
  decoderInstall.progress = '正在连接 GitHub…'
  try {
    await api.invoke('settings.downloadDecoder')
    toast('success', '转写解码器已就绪')
  } catch (err) {
    decoderInstall.error = errorMessage(err)
  } finally {
    decoderInstall.progress = ''
  }
}

const pendingDelete = ref<TranscribeModelId | null>(null)

async function modelAction(action: 'settings.deleteModel' | 'settings.downloadModel' | 'settings.pauseModel' | 'transcribe.selectModel', id: TranscribeModelId): Promise<void> {
  try {
    pendingDelete.value = null
    await api.invoke(action, id)
    if (action === 'settings.deleteModel') toast('success', '模型已删除')
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

const settings = computed(() => store.settings)
const ffmpeg = computed(() => store.ffmpeg)

const ENGINES: ReadonlyArray<{ id: SearchEngine; label: string }> = [
  { id: 'bing', label: '必应 Bing' },
  { id: 'baidu', label: '百度' },
  { id: 'google', label: 'Google' },
  { id: 'duckduckgo', label: 'DuckDuckGo' }
]

const TASK_LIMITS = [1, 2, 3, 4, 5, 6]
const SEGMENT_LIMITS = [2, 4, 6, 8, 12, 16]

const FFMPEG_SOURCE: Record<string, string> = {
  setting: '来自设置',
  env: '来自环境变量 FFMPEG_PATH',
  path: '来自 PATH'
}

const ffmpegTitle = computed(() => store.ffmpeg.path ?? '')

function setNumber(key: 'maxConcurrent' | 'segmentConcurrency', event: Event): void {
  const value = Number((event.target as HTMLSelectElement).value)
  void updateSettings({ [key]: value })
}

function setEngine(event: Event): void {
  void updateSettings({ searchEngine: (event.target as HTMLSelectElement).value as SearchEngine })
}

function toggleRemux(event: Event): void {
  void updateSettings({ remuxToMp4: (event.target as HTMLInputElement).checked })
}

async function chooseDir(): Promise<void> {
  try {
    await api.invoke('settings.chooseDir')
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

async function openDir(): Promise<void> {
  try {
    await api.invoke('settings.openDir')
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

async function chooseFfmpeg(): Promise<void> {
  try {
    store.ffmpeg = await api.invoke('settings.chooseFfmpeg')
  } catch (err) {
    toast('error', errorMessage(err))
  }
}

/** 清掉手动指定的路径，主进程会重新探测并推送结果。 */
async function autoDetectFfmpeg(): Promise<void> {
  await updateSettings({ ffmpegPath: '' })
}
</script>

<template>
  <section class="settings-view scroll-y">
    <SideHeader title="设置" subtitle="转写模型、下载与浏览器" />

    <div v-if="settings" class="content">
      <section class="group">
        <h3>转写模型</h3>
        <div v-if="selected?.ready && !store.transcribe.canDecode" class="setup" aria-live="polite">
          <strong v-if="!store.transcribe.decoder">缺少 FFmpeg，无法读取音视频</strong>
          <template v-if="!store.transcribe.decoder">
            <p v-if="decoderInstall.error" role="alert">{{ decoderInstall.error }}</p>
            <div class="row">
              <button class="btn btn-primary install-decoder" :disabled="!!decoderInstall.progress" @click="installDecoder">
                {{ decoderInstall.progress || (decoderInstall.error ? '重试下载 FFmpeg' : '下载 FFmpeg') }}
              </button>
              <button class="btn" :disabled="!!decoderInstall.progress" @click="chooseFfmpeg">选择本机程序</button>
            </div>
            <div v-if="decoderInstall.progress" class="meter">
              <progress :value="decoderInstall.total ? decoderInstall.received : undefined" :max="decoderInstall.total || 1" aria-label="FFmpeg"></progress>
              <span v-if="decoderInstall.total">{{ formatBytes(decoderInstall.received) }} / {{ formatBytes(decoderInstall.total) }} · {{ Math.floor(100 * decoderInstall.received / decoderInstall.total) }}%</span>
            </div>
            <p>未找到内置解码器，可从 GitHub 下载备用版本。</p>
          </template>
          <p v-else-if="!store.transcribe.canDecode" role="alert">识别引擎加载失败，请重新安装应用。</p>
        </div>
        <p class="tip">只需下载你要用的一款。模型保存在本机，转写时无需联网。</p>
        <div v-for="model in store.transcribe.models" :key="model.id" class="model" :data-model="model.id">
          <div class="row">
            <div class="field-label">
              <strong>{{ model.label }}</strong>
              <span class="tip">
                <template v-if="!model.ready && (model.received || model.downloading)">{{ formatBytes(model.received) }} / </template>
                {{ formatBytes(model.sizeBytes) }}
                <template v-if="model.downloading"> · {{ Math.floor(100 * model.received / model.sizeBytes) }}%</template>
                <template v-else-if="model.ready"> · 已下载</template>
                <template v-else-if="model.received && !model.error"> · 已暂停</template>
              </span>
            </div>
            <span v-if="model.ready && model.id === store.transcribe.selectedModel" class="current">
              <i class="fa-solid fa-circle-check"></i> 使用中
            </span>
            <button v-else-if="model.ready" class="btn" @click="modelAction('transcribe.selectModel', model.id)">使用</button>
            <button v-else-if="model.downloading" class="btn" @click="modelAction('settings.pauseModel', model.id)">暂停</button>
            <button v-else class="btn" @click="modelAction('settings.downloadModel', model.id)">
              <i class="fa-solid fa-download"></i>{{ model.error ? '重试' : model.received ? '继续' : '下载' }}
            </button>
            <button v-if="model.ready && !model.downloading && pendingDelete !== model.id" class="btn btn-danger delete-model"
              :aria-label="'删除 ' + model.label" @click="pendingDelete = model.id">删除</button>
          </div>
          <div v-if="model.ready && pendingDelete === model.id" class="row" role="group" aria-label="确认删除模型">
            <span class="tip">删除 {{ model.label }}？已生成的转写记录会保留。</span>
            <button class="btn cancel-delete" @click="pendingDelete = null">取消</button>
            <button class="btn btn-danger confirm-delete" @click="modelAction('settings.deleteModel', model.id)">确认删除</button>
          </div>
          <div v-if="!model.ready && (model.downloading || model.received)" class="meter">
            <progress :value="model.received" :max="model.sizeBytes" :aria-label="model.label"></progress>
            <span v-if="model.downloading">{{ model.phase }}</span>
          </div>
          <p class="tip" :class="{ failure: model.error }" :role="model.error ? 'alert' : undefined">{{ model.error || model.hint }}</p>
        </div>
        <p class="tip">来源为 Hugging Face，连接失败时尝试 hf-mirror.com。请遵守各模型的使用许可。</p>
      </section>

      <section class="group">
        <h3>下载位置</h3>
        <div class="row">
          <div class="field">
            <label>视频保存到</label>
            <span class="path" :title="settings.downloadDir">{{ settings.downloadDir }}</span>
          </div>
          <button class="btn" title="打开下载文件夹" @click="openDir"><i class="fa-solid fa-folder-open"></i>打开</button>
          <button class="btn" title="选择其他文件夹" @click="chooseDir">
            <i class="fa-solid fa-folder"></i>更改
          </button>
        </div>
        <p class="tip">未完成的任务先存放在该文件夹下的 .vdl-tmp 子目录中，完成后移到上一级。</p>
      </section>

      <section class="group">
        <h3>任务与速度</h3>
        <label class="row">
          <span class="field-label">同时下载的任务数</span>
          <select class="select" :value="settings.maxConcurrent" @change="setNumber('maxConcurrent', $event)">
            <option v-for="n in TASK_LIMITS" :key="n" :value="n">{{ n }}</option>
          </select>
        </label>
        <label class="row">
          <span class="field-label">单个流任务的并发连接数</span>
          <select class="select" :value="settings.segmentConcurrency" @change="setNumber('segmentConcurrency', $event)">
            <option v-for="n in SEGMENT_LIMITS" :key="n" :value="n">{{ n }}</option>
          </select>
        </label>
        <p class="tip">并发连接数越高，HLS / DASH 分片下载越快；如果网站限制了请求频率，可以调低。</p>
      </section>

      <section class="group">
        <h3>视频合并与转封装（可选）</h3>
        <div class="status" :class="ffmpeg.path ? 'ok' : 'missing'">
          <i class="fa-solid" :class="ffmpeg.path ? 'fa-circle-check' : 'fa-circle-exclamation'"></i>
          <div class="status-body">
            <template v-if="ffmpeg.path">
              <strong>已检测到 ffmpeg <span v-if="ffmpeg.version" class="version">{{ ffmpeg.version }}</span></strong>
              <span class="path" :title="ffmpegTitle">{{ ffmpeg.path }}</span>
              <span class="tip">{{ FFMPEG_SOURCE[ffmpeg.source ?? ''] ?? '' }}</span>
            </template>
            <template v-else>
              <strong>未设置合并程序，不影响转写</strong>
              <span class="tip">DASH 与分离式 HLS 的音视频将分别保存为两个文件；TS 封装的 HLS 不会被转封装。</span>
            </template>
          </div>
        </div>
        <div class="row">
          <button class="btn" title="手动指定 ffmpeg 可执行文件" @click="chooseFfmpeg">
            <i class="fa-solid fa-folder-open"></i>选择 ffmpeg 程序
          </button>
          <button v-if="settings.ffmpegPath" class="btn" title="清除手动指定的路径，重新在 PATH 中查找" @click="autoDetectFfmpeg">
            <i class="fa-solid fa-wand-magic-sparkles"></i>自动检测
          </button>
        </div>
        <label class="row switch-row">
          <span class="field-label">
            把 TS 封装的 HLS 转封装为 MP4
            <span class="tip">需要 ffmpeg。仅重新封装，不重新编码，速度很快。</span>
          </span>
          <span class="switch" :class="{ on: settings.remuxToMp4 }">
            <input type="checkbox" :checked="settings.remuxToMp4" @change="toggleRemux" />
            <i></i>
          </span>
        </label>
      </section>

      <section class="group">
        <h3>地址栏</h3>
        <label class="row">
          <span class="field-label">输入文字时使用的搜索引擎</span>
          <select class="select" :value="settings.searchEngine" @change="setEngine">
            <option v-for="engine in ENGINES" :key="engine.id" :value="engine.id">{{ engine.label }}</option>
          </select>
        </label>
      </section>

      <section class="group passwords">
        <label class="password-setting">
          <strong>密码管理</strong>
          <input type="checkbox" role="switch" class="password-toggle" aria-label="密码管理"
            :checked="settings.passwordManagerEnabled"
            @change="updateSettings({ passwordManagerEnabled: ($event.target as HTMLInputElement).checked })" />
        </label>
        <p>{{ settings.passwordManagerEnabled
          ? '已开启。点击登录框，在 CourseNeedMe 面板中输入一次或选择账号。登录后确认保存，无痕页不启用。'
          : '已关闭。点击登录框可重新开启，已保存的账号会保留。' }}</p>
        <h3>已保存的密码</h3>
        <p v-if="!sites.length">尚未保存密码</p>
        <div v-for="site in sites" :key="site.id" class="row">
          <span style="overflow-wrap:anywhere">{{ site.origin }}<br /><bdi>{{ site.username }}</bdi></span>
          <template v-if="removing === site.id">
            <button class="btn" @click="removing = null">取消</button>
            <button class="btn forget" @click="forget(site.id)">确认删除</button>
          </template>
          <button v-else class="btn remove-login" @click="removing = site.id">删除</button>
        </div>
      </section>

      <p class="about"><img src="/CourseNeedMe.svg" alt="" width="28" height="28" />CourseNeedMe {{ store.appVersion }} · Electron + Vue 3 + Font Awesome</p>
    </div>
  </section>
</template>

<style scoped>
.password-setting { display: flex; justify-content: space-between; align-items: center; cursor: pointer; }
.password-toggle { appearance: none; width: 36px; height: 21px; padding: 3px; background: var(--text-3); border: 0; border-radius: 20px; cursor: pointer; }
.password-toggle::before { content: ''; display: block; width: 15px; height: 15px; border-radius: 50%; background: white; transition: transform .15s; }
.password-toggle:checked { background: var(--accent); }
.password-toggle:checked::before { transform: translateX(15px); }
.password-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
.passwords p { font-size: 12px; line-height: 1.6; color: var(--text-2); margin: 8px 0 14px; }
.setup {
  background: var(--warning-soft);
  border: 1px solid var(--warning);
  border-radius: var(--radius);
  padding: 12px;
  margin-bottom: 16px;
  line-height: 1.55;
  font-size: 13px;
}
.setup strong { font-size: 15px; }
.setup p { margin: 6px 0 0; overflow-wrap: anywhere; }
.setup [role="alert"], .model .failure { color: var(--text); font-weight: 700; }
.install-decoder { white-space: normal; height: auto; min-height: 34px; }
.install-decoder:disabled { opacity: 1; }

.model {
  padding: 4px 0 10px;
  border-bottom: 1px solid var(--border);
  font-size: 13px;
}

.model .tip { margin-top: 3px; overflow-wrap: anywhere; }
.current { font-size: 12px; color: var(--success); }
.failure { color: var(--warning); }
.meter { margin-top: 8px; font-size: 12px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
progress { appearance: none; display: block; width: 100%; height: 10px; margin-bottom: 5px; }
progress::-webkit-progress-bar { background: var(--border-strong); border-radius: 6px; }
progress::-webkit-progress-value { background: var(--accent); border-radius: 6px; }

.settings-view {
  min-height: 0;
  overflow-y: auto;
  scrollbar-gutter: stable;
}

.content {
  padding: 4px 14px 20px;
}

.group {
  padding: 14px 0 16px;
  border-bottom: 1px solid var(--border);
}

.group:last-of-type {
  border-bottom: 0;
}

h3 {
  margin: 0 0 10px;
  color: var(--text);
  font-size: 12.5px;
  font-weight: 700;
  letter-spacing: 0.04em;
}

.row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}

.field {
  display: flex;
  flex-direction: column;
  flex: 1 1 100%;
  min-width: 0;
  margin-bottom: 2px;
}

.field label {
  color: var(--text-2);
  font-size: 12px;
}

.path {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--mono);
  font-size: 12px;
  user-select: text;
}

.field-label {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
}

.tip {
  display: block;
  margin: 6px 0 0;
  color: var(--text-3);
  font-size: 12px;
  line-height: 1.5;
}

.row label,
label.row {
  cursor: pointer;
}

.status {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  margin-top: 10px;
  padding: 10px;
  border-radius: var(--radius);
  background: var(--accent-soft);
}

.status.ok {
  background: var(--success-soft);
  color: var(--success);
}

.status.missing {
  background: var(--warning-soft);
  color: var(--warning);
}

.status > i {
  margin-top: 3px;
  font-size: 15px;
}

.status-body {
  display: flex;
  flex-direction: column;
  min-width: 0;
  color: var(--text);
}

.status-body strong {
  font-size: 13px;
}

.status-body .path {
  color: var(--text-2);
}

.version {
  margin-left: 6px;
  color: var(--text-3);
  font-weight: 400;
}

.status .tip {
  margin-top: 3px;
  color: var(--text-2);
}

.switch-row {
  margin-top: 14px;
}

.switch {
  position: relative;
  flex: none;
  width: 38px;
  height: 22px;
}

.switch input {
  position: absolute;
  inset: 0;
  margin: 0;
  opacity: 0;
  cursor: pointer;
}

.switch i {
  position: absolute;
  inset: 0;
  border-radius: 11px;
  background: var(--border-strong);
  transition: background-color 0.15s;
  pointer-events: none;
}

.switch i::before {
  content: '';
  position: absolute;
  top: 3px;
  left: 3px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #ffffff;
  transition: transform 0.15s;
}

.switch.on i {
  background: var(--accent);
}

.switch.on i::before {
  transform: translateX(16px);
}

.about img { display: block; margin: 0 auto 6px; }

.about {
  margin: 10px 0 0;
  color: var(--text-3);
  font-size: 12px;
  text-align: center;
}
</style>
