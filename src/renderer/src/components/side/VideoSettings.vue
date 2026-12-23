<script setup lang="ts">
import { computed, ref } from 'vue'
import { formatBytes } from '@shared/media'
import type { Acceleration, TranscribeModelId } from '@shared/types'
import { enabled } from '@shared/extensions'
import { decoderInstall, errorMessage, store, toast, updateSettings } from '../../store'

const api = window.api
const gpu = computed(() => store.transcribe.acceleration)
const modes: Record<Acceleration, string> = { auto: '自动', cpu: '仅 CPU', directml: 'DirectML', cuda: 'CUDA', coreml: 'Core ML' }
const busy = computed(() => gpu.value?.installing || store.transcribe.jobs.some(j => j.status === 'running'))
async function changeDevice(mode: Acceleration, install = false) {
  try { await api.invoke('transcribe.acceleration', mode, install) }
  catch (e) { toast('error', errorMessage(e)) }
}
const pendingRuntime = ref<Acceleration | null>(null)
async function removeRuntime(id: Acceleration) {
  pendingRuntime.value = null
  try {
    await api.invoke('settings.removeAcceleration', id)
    toast('success', modes[id] + ' 运行库已删除')
  } catch (e) { toast('error', errorMessage(e)) }
}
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
  <section class="video-preferences">


    <div v-if="settings" class="content">
      <section class="group">
        <h3>转写模型</h3>
        <div v-if="gpu" class="asr-hardware">
          <label class="row">硬件加速
            <select class="select" aria-label="硬件加速" :value="gpu.mode" :disabled="busy || !enabled(store.settings,'video')"
              @change="changeDevice(($event.target as HTMLSelectElement).value as Acceleration)">
              <option value="auto">自动</option>
              <option value="cpu">仅 CPU</option>
              <option v-for="id in gpu.devices" :key="id" :value="id">{{ modes[id] }}</option>
            </select>
          </label>
          <p class="tip" aria-live="polite">{{ gpu.status || (gpu.mode === 'cpu' ? '仅使用本机处理器。' : '使用已安装的后端，不可用时回退 CPU。') }}</p>
          <div v-for="id in gpu.installed" :key="id" :data-runtime="id">
            <div class="row">
              <span>已安装 {{ modes[id] }}</span>
              <button class="btn" :disabled="busy" :aria-label="'删除 ' + modes[id] + ' 运行库'" @click="pendingRuntime = id">删除</button>
            </div>
            <template v-if="pendingRuntime === id">
              <p class="tip">仅删除本应用的 {{ modes[id] }} 运行库，保留系统驱动、模型和转写记录。{{ gpu.mode === id ? '删除后切回自动模式。' : '' }}</p>
              <div class="row">
                <button class="btn" @click="pendingRuntime = null">取消</button>
                <button class="btn btn-danger" :disabled="busy" @click="removeRuntime(id)">确认删除</button>
              </div>
            </template>
          </div>
          <progress v-if="gpu.installing" aria-label="运行库安装中"></progress>
          <template v-for="id in gpu.devices" :key="id">
            <button v-if="!gpu.installed.includes(id) && (gpu.mode === 'auto' || gpu.mode === id)"
              class="btn" :disabled="busy || !enabled(store.settings,'video')" @click="changeDevice(id, true)">安装并使用 {{ modes[id] }}</button>
          </template>
          <p v-if="gpu.mode !== 'cpu'" class="tip">按需从 PyPI 安装，需 Python 3.10–3.12 和 pip。沿用现有模型。小模型用 CPU 可能更快。</p>
          <p v-if="gpu.devices.includes('cuda') && ['cuda','auto'].includes(gpu.mode)" class="tip">CUDA 需 NVIDIA 显卡及本机 CUDA 12、cuDNN 9。Windows 可优先用 DirectML。</p>
        </div>
        <div v-if="selected?.ready && !store.transcribe.canDecode" class="setup" aria-live="polite">
          <strong v-if="!store.transcribe.decoder">缺少 FFmpeg，无法读取音视频</strong>
          <template v-if="!store.transcribe.decoder">
            <p v-if="decoderInstall.error" role="alert">{{ decoderInstall.error }}</p>
            <div class="row">
              <button class="btn btn-primary install-decoder" :disabled="!!decoderInstall.progress || !enabled(store.settings,'video')" @click="installDecoder">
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
              <span v-if="model.id==='sensevoice'" class="recommended">
                <i v-if="!store.transcribe.models.some(m=>m.ready&&!m.downloading)" class="fa-solid fa-triangle-exclamation"></i> 推荐
              </span>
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
            <span class="tip">删除 {{ model.label }}？已生成的转写记录会保留。<template v-if="enabled(store.settings,'video')&&store.transcribe.models.filter(m=>m.ready).length===1">删除最后一款模型会关闭视频理解并停止相关任务。</template></span>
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

    </div>
  </section>
</template>

<style scoped src="./settings.css"></style>

<style scoped>
.recommended{display:inline-flex;align-items:center;gap:4px;margin-left:5px;padding:2px 6px;font-size:11px;font-weight:600;border-radius:5px;color:var(--accent);background:var(--accent-soft)}
.recommended i{color:var(--warning)}
</style>
