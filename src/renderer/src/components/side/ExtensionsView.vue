<script setup lang="ts">
import { compareVersions, type InstalledPlugin, type CatalogItem, type PluginState } from '@shared/plugins'
import type { Mode } from '@shared/permissions'
import { computed, ref, watch, onUnmounted } from 'vue'
import { extensions, extensionLogo, enabled, type ExtensionId } from '@shared/extensions'
import { settingsViews } from '../../extensions'
import { store, extensionSettings, toast, errorMessage } from '../../store'
import { downloading, transfer } from '../../pluginTransfer'
import SideHeader from './SideHeader.vue'
import PermissionRow from './PermissionRow.vue'

const busy = ref(false)
const tab = ref<'已下载' | '搜索' | '导入'>('已下载')
const tabs = ['已下载', '搜索', '导入'] as const
const api = window.api
const state = ref<PluginState>({ items: [], errors: [], libraries: [] })
const available = ref<CatalogItem[]>([])
const library = ref(''),
  newSource = ref(''),
  replacing = ref('')
const versions = ref<Record<string, string>>({})
function chosen(p: CatalogItem) {
  return p.versions.find((v) => v.version === versions.value[p.id]) ?? p.versions[p.versions.length - 1]
}
function installed(id: string) {
  return state.value.items.find((p) => p.id === id)
}
function caption(p: CatalogItem) {
  const local = installed(p.id),
    pin = chosen(p)
  if (extensions.some((e) => e.id === p.id && e.id !== 'classic')) return 'ID 冲突'
  if (!local) return '下载'
  if (local.sha256 === pin.sha256) return '已下载'
  if (
    (local.registry !== library.value && !(p.id === 'classic' && !library.value)) ||
    !p.versions.some((v) => v.sha256 === local.sha256 && v.version === local.version)
  )
    return 'ID 冲突'
  return compareVersions(local.version, pin.version) < 0 ? '更新' : '切换版本'
}
let request = 0,
  navigation = 0
const fetching = ref(false),
  catalogError = ref(''),
  adding = ref(false)
onUnmounted(() => {
  request++
  navigation++
})
function displayCatalog(items: CatalogItem[]) {
  available.value = items
  versions.value = Object.fromEntries(
    items.map((p) => {
      const prev = versions.value[p.id]
      return [
        p.id,
        p.versions.some((v) => v.version === prev) ? prev : p.versions[p.versions.length - 1].version,
      ]
    }),
  )
}
async function changeSource(url: string) {
  const token = ++request
  if (url !== library.value) {
    available.value = []
    versions.value = {}
  }
  library.value = url
  replacing.value = ''
  catalogError.value = ''
  fetching.value = true
  try {
    const cached = await api.invoke('plugins.cached', url)
    if (token !== request) return
    if (cached) displayCatalog(cached.plugins)
    const fresh = await api.invoke('plugins.catalog', url)
    if (token === request) displayCatalog(fresh.plugins)
  } catch (err) {
    if (token === request)
      catalogError.value = (available.value.length ? '刷新失败，显示本机缓存。' : '') + errorMessage(err)
  } finally {
    if (token === request) fetching.value = false
  }
}
async function addSource() {
  const url = newSource.value.trim(),
    here = navigation
  if (!url || adding.value) return
  adding.value = true
  try {
    const result = await api.invoke('plugins.catalog', url)
    if (newSource.value.trim() === url) newSource.value = ''
    if (here === navigation) {
      request++
      fetching.value = false
      catalogError.value = ''
      library.value = result.url
      versions.value = {}
      displayCatalog(result.plugins)
      tab.value = '搜索'
    } else toast('success', '已添加 ' + result.name)
  } catch (err) {
    toast('error', errorMessage(err))
  } finally {
    adding.value = false
  }
}
async function forgetSource() {
  const url = library.value
  void changeSource('')
  try {
    sync(await api.invoke('plugins.forget', url))
  } catch (err) {
    toast('error', errorMessage(err))
  }
}
const search = ref(''),
  link = ref(''),
  failure = ref(''),
  progress = ref('')
const detail = ref<string>(),
  confirm = ref<'enable' | 'remove'>()
const scope = (m: string[]) => m.map((x) => (x === '<all_urls>' ? '全部 HTTP / HTTPS 网站' : x)).join('、')
const current = computed(() => state.value.items.find((p) => p.id === detail.value))
const classic = computed(() => state.value.items.find((p) => p.id === 'classic'))
const bundled = computed(() => extensions.filter((p) => p.id !== 'classic' || classic.value))
const normalized = (name: string) =>
  name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u200b-\u200f\ufeff]/g, '')
const duplicateNames = computed(() => {
  const seen = new Set<string>(),
    duplicates = new Set<string>()
  for (const p of [...extensions, ...state.value.items.filter((item) => item.id !== 'classic')]) {
    const name = normalized(p.name)
    if (seen.has(name)) duplicates.add(name)
    seen.add(name)
  }
  return duplicates
})
const results = computed(() =>
  available.value.filter((p) =>
    [p.name, p.id, p.description, p.author, ...p.keywords]
      .join(' ')
      .toLowerCase()
      .includes(search.value.trim().toLowerCase()),
  ),
)
function sync(value: PluginState) {
  state.value = value
  if (extensionSettings.value === 'classic' && !classic.value) extensionSettings.value = null
  if (detail.value && !current.value) detail.value = undefined
}
onUnmounted(api.on('plugins', sync))
void api
  .invoke('plugins.state')
  .then(sync)
  .catch((e) => (failure.value = errorMessage(e)))
watch(
  () => current.value?.revision,
  () => (confirm.value = undefined),
  { flush: 'sync' },
)
async function run(label: string, task: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  progress.value = label
  failure.value = ''
  try {
    await task()
  } catch (e) {
    failure.value = errorMessage(e)
    toast('error', failure.value)
  } finally {
    busy.value = false
    progress.value = ''
    confirm.value = undefined
  }
}
function switchTab(name: (typeof tabs)[number]) {
  navigation++
  tab.value = name
  failure.value = ''
  if (name === '搜索') changeSource(library.value)
}
async function install(kind: 'official' | 'github' | 'repair', value: string, p?: CatalogItem) {
  const pin = p ? chosen(p) : undefined
  const choice = pin
    ? {
        registry: library.value,
        version: pin.version,
        sha256: pin.sha256,
        replace: installed(value)?.revision,
      }
    : undefined
  if (downloading.value) return
  const here = navigation,
    prev = detail.value
  downloading.value = true
  try {
    sync(await api.invoke('plugins.install', kind, value.trim(), choice))
    if (here === navigation && detail.value === prev && !extensionSettings.value) {
      replacing.value = ''
      detail.value = undefined
      tab.value = '已下载'
    }
    if (kind === 'github' && link.value === value) link.value = ''
    toast('success', '安装成功，请检查插件权限后手动开启')
  } catch (e) {
    toast('error', errorMessage(e))
  } finally {
    downloading.value = false
    transfer.value = undefined
  }
}
function openDetail(item: InstalledPlugin) {
  detail.value = item.id
  confirm.value = undefined
  failure.value = ''
}
function remove(item: InstalledPlugin) {
  void run('正在移至回收站…', async () => {
    sync(await api.invoke('plugins.remove', item.id, item.revision))
    extensionSettings.value = null
    detail.value = undefined
    toast('success', '插件已移至回收站')
  })
}
function togglePackage(item: InstalledPlugin, verified = false) {
  if (!item.enabled && !verified) {
    openDetail(item)
    confirm.value = 'enable'
    return
  }
  void run('正在切换…', async () =>
    sync(await api.invoke('plugins.toggle', item.id, !item.enabled, item.revision)),
  )
}
function rescan() {
  void run('正在扫描…', async () => {
    sync(await api.invoke('plugins.refresh'))
    toast('success', '已刷新插件目录')
  })
}
function openFolder() {
  void run('正在打开…', () => api.invoke('plugins.open'))
}
const missing = computed(() => !store.transcribe.models.some((m) => m.ready && !m.downloading))
const warning = '缺少必要组件，请在设置下载'
const selected = computed(() => bundled.value.find((ext) => ext.id === extensionSettings.value))
const writing = ref<boolean>()
const review = ref<boolean>()
const firstReview = ref(true)
const interval = ref(200)
function changeInterval(event: Event) {
  const input = event.target as HTMLInputElement
  if (Number.isSafeInteger(input.valueAsNumber) && input.valueAsNumber > 0)
    void setReview(extensionSettings.value === 'skill' ? 'skill' : 'memory', true, input.valueAsNumber)
  else toast('error', '调用间隔必须是正整数')
  input.value = String(interval.value)
}
const saving = ref(false)
async function setReview(id: ExtensionId, value?: boolean, count = interval.value, first = firstReview.value) {
  if (id !== 'memory' && id !== 'skill') return
  saving.value = true
  try {
    const policy = await window.api.invoke(id === 'skill' ? 'extensions.skillPolicy' : 'extensions.memoryPolicy',
      value === undefined ? undefined : { required: value, interval: count, first })
    if (extensionSettings.value === id) {
      firstReview.value = policy.first
      review.value = policy.required
      interval.value = policy.interval
    }
  } catch (err) {
    toast('error', errorMessage(err))
  } finally {
    saving.value = false
  }
}
async function writingPreference(value?: boolean) {
  saving.value = true
  try {
    const result = await window.api.invoke('extensions.writing', 'skill', value)
    if (extensionSettings.value === 'skill') writing.value = result
  } catch (err) {
    toast('error', errorMessage(err))
  } finally {
    saving.value = false
  }
}
watch(
  extensionSettings,
  (id) => {
    writing.value = undefined
    review.value = undefined
    if (id === 'skill') void writingPreference()
    if (id) void setReview(id)
  },
  { immediate: true },
)
const blocked = (id: ExtensionId) => id === 'video' && missing.value && !enabled(store.settings, id)
const permissionBusy = ref(false)
function pluginPermissionMode(item: InstalledPlugin, key: string): Mode {
  const mode = store.ai?.permissions[key] ?? 'off'
  return mode === 'ask' && item.automation?.autoApprove === key && item.features.autoApprove
    ? 'allow'
    : mode
}
async function selectPluginPermission(key: string, mode: Mode) {
  const item = current.value
  if (busy.value || permissionBusy.value || featureBusy.value || !item?.enabled) return
  permissionBusy.value = true
  try {
    if (item.automation?.autoApprove === key) {
      if (mode === 'allow') {
        if ((store.ai?.permissions[key] ?? 'off') !== 'ask')
          store.ai = await api.invoke('ai.permission', key, 'ask')
        if (!item.features.autoApprove)
          sync(await api.invoke('plugins.feature', item.id, 'autoApprove', true, item.revision))
      } else {
        if (item.features.autoApprove)
          sync(await api.invoke('plugins.feature', item.id, 'autoApprove', false, item.revision))
        if (mode === 'off' || (store.ai?.permissions[key] ?? 'off') !== 'ask')
          store.ai = await api.invoke('ai.permission', key, mode)
      }
    } else {
      store.ai = await api.invoke('ai.permission', key, mode)
    }
  } catch (err) {
    toast('error', errorMessage(err))
  } finally {
    permissionBusy.value = false
  }
}
const featureBusy = ref(false)
const learningBusy = ref(false)
async function resetPluginLearning(item: InstalledPlugin, kind: 'memory' | 'skill') {
  if (busy.value || featureBusy.value || permissionBusy.value || learningBusy.value) return
  learningBusy.value = true
  try {
    await api.invoke('plugins.resetLearning', item.id, kind, item.revision)
    toast('success', kind === 'memory' ? '已重置插件内置记忆' : '已重置插件内置 SKILL')
  } catch (err) {
    toast('error', errorMessage(err))
  } finally {
    learningBusy.value = false
  }
}
async function setPluginFeature(
  item: InstalledPlugin,
  feature: keyof InstalledPlugin['features'],
  value: boolean,
) {
  if (busy.value || featureBusy.value || permissionBusy.value || !item.enabled) return
  featureBusy.value = true
  try {
    sync(await api.invoke('plugins.feature', item.id, feature, value, item.revision))
  } catch (err) {
    toast('error', errorMessage(err))
  } finally {
    featureBusy.value = false
  }
}
async function toggle(id: ExtensionId) {
  if (blocked(id)) return
  busy.value = true
  try {
    store.settings = await window.api.invoke('extensions.set', id, !enabled(store.settings, id))
  } catch (err) {
    toast('error', errorMessage(err))
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <section
    v-if="selected"
    :key="selected.id"
    class="extension-detail settings-view scroll-y"
    :data-settings="selected.id"
  >
    <SideHeader :title="selected.name">
      <button
        class="text-btn"
        @click="() => {          extensionSettings = null
          detail = undefined
          confirm = undefined
        }"
      >
        <i class="fa-solid fa-chevron-left"></i> 返回拓展
      </button>
    </SideHeader>
    <div class="intro">
      <div class="line">
        <strong>启用拓展</strong>
        <button
          role="switch"
          :aria-label="selected.name"
          :aria-checked="enabled(store.settings, selected.id)"
          :disabled="busy || blocked(selected.id)"
          :title="blocked(selected.id) ? warning : undefined"
          @click="toggle(selected.id)"
        >
          <span></span>
        </button>
      </div>
      <p v-if="selected.id === 'video' && missing" class="warning" role="status">
        <i class="fa-solid fa-triangle-exclamation"></i> {{ warning }}。任选一款转写模型，下载完成后开启。
      </p>
      <p>{{ selected.description }}</p>
      <p v-if="selected.id === 'video'">
        {{
          enabled(store.settings, 'video')
            ? '关闭后暂停下载，停止转写和截帧，清理临时录制。模型与记录保留。'
            : '关闭时仍可下载模型和调整下载参数。'
        }}
      </p>
      <div v-if="selected.id === 'skill'" class="line preference">
        <strong>允许 AI 新建和更新技能</strong>
        <button role="switch" aria-label="允许 AI 写入技能" :aria-checked="!!writing"
          :disabled="saving || writing === undefined" @click="writingPreference(!writing)">
          <span></span>
        </button>
      </div>
      <div v-if="selected.id === 'memory' || selected.id === 'skill'" class="line preference">
        <strong>{{ selected.id === 'memory' ? '强制 AI 读取和更新记忆' : '强制 AI 查阅技能' }}</strong>
        <button role="switch" :aria-label="selected.id === 'memory' ? '强制 AI 读取和更新记忆' : '强制 AI 查阅技能'"
          :aria-checked="!!review" :disabled="saving || review === undefined" @click="setReview(selected.id, !review)">
          <span></span>
        </button>
      </div>
      <template v-if="(selected.id === 'memory' || selected.id === 'skill') && review">
        <div class="line">
          <strong>首次强制</strong>
          <button role="switch" aria-label="首次强制" :aria-checked="firstReview" :disabled="saving"
            @click="setReview(selected.id, true, interval, !firstReview)"><span></span></button>
        </div>
        <p v-if="firstReview">每次开启 AI 服务时，立即要求{{ selected.id === 'skill' ? '查阅技能' : '读取和更新记忆' }}。</p>
        <label class="line cadence">
          <strong>工具调用间隔</strong>
          <input type="number" min="1" step="1" :value="interval" :disabled="saving"
            @change="changeInterval" @keydown.enter.prevent="($event.target as HTMLInputElement).blur()" />
          次
        </label>
        <p v-if="selected.id === 'skill'">推荐 500 次。搜索或读取技能后重新计数，不要求执行。建议按需新增、更新或调用技能。自动化和快速响应的内部步骤不计入。</p>
        <p v-else>推荐 200 次。读取和写入分别计数，主动读取、新建或更新会重置对应计数。到期后须补齐才能继续。自动化和快速响应的内部步骤不计入。</p>
      </template>
    </div>
    <div v-if="selected.id === 'classic' && classic" class="intro">
      <div class="line">
        <strong>官方 · v{{ classic.version }}</strong
        ><button
          class="text-btn danger"
          @click="() => {            if(!classic)return; openDetail(classic)
            confirm = 'remove'
          }"
        >
          删除
        </button>
      </div>
      <div v-if="confirm === 'remove'">
        <p>将整个插件文件夹移至回收站，关闭本地播放器并刷新已启用的网页。站点设置保留。</p>
        <div class="line">
          <button class="btn" @click="confirm = undefined">取消</button
          ><button class="btn btn-danger" :disabled="busy" @click="remove(classic)">确认删除</button>
        </div>
      </div>
    </div>
    <component v-if="settingsViews[selected.id]" :is="settingsViews[selected.id]" />
  </section>
  <section v-else-if="current && current.id !== 'classic'" class="extension-detail settings-view scroll-y">
    <SideHeader :title="current.name"
      ><button
        class="text-btn"
        @click="() => {          detail = undefined
          confirm = undefined
        }"
      >
        ‹ 返回拓展
      </button></SideHeader
    >
    <div class="intro">
      <div class="line">
        <strong>启用拓展</strong
        ><button
          role="switch"
          :aria-checked="current.enabled"
          :disabled="busy"
          @click="togglePackage(current)"
        >
          <span></span>
        </button>
      </div>
      <p>{{ current.official ? '官方' : '第三方' }} · {{ current.author }} · v{{ current.version }}</p>
      <p>
        ID · {{ current.id }}<br />来源 ·
        {{ current.official ? '官方插件库' : current.registry || '直接导入或依赖' }}
      </p>
      <p>{{ current.description }}</p>
      <template v-if="current.dependencies.length">
        <strong>插件依赖</strong>
        <p v-for="dep in current.dependencies" :key="dep.id">
          {{ dep.id }} · {{ dep.version }} ·
          {{
            installed(dep.id)?.sha256 !== dep.sha256
              ? '缺失或冲突'
              : installed(dep.id)?.enabled
                ? '已开启'
                : '待开启'
          }}
        </p>
        <button
          v-if="current.dependencies.some((d) => installed(d.id)?.sha256 !== d.sha256)"
          class="text-btn"
          :disabled="downloading"
          @click="install('repair', current.id)"
        >
          补齐依赖
        </button>
      </template>
      <p v-if="current.matches.length">网页范围 · {{ scope(current.matches) }}</p>
      <div
        v-if="current.automation?.mouseCurves || current.automation?.autoApprove || current.permissions.length"
        class="plugin-switches"
        :data-plugin-switches="current.id"
      >
        <div v-if="current.automation?.mouseCurves" class="plugin-feature" :data-plugin-feature="current.id">
          <div class="line feature-line">
            <strong>鼠标随机轨迹</strong>
            <button
              role="switch"
              aria-label="鼠标随机轨迹"
              :aria-checked="current.features.mouseCurves"
              :disabled="busy || permissionBusy || featureBusy || !current.enabled"
              @click="setPluginFeature(current, 'mouseCurves', !current.features.mouseCurves)"
            >
              <span></span>
            </button>
          </div>
          <p>开启后，AI 的移动、点击和拖动默认从插件提供的录制轨迹中随机选择并适配起终点；mouse_drag 与 mouse_path 可传 humanize=false 保持标准直线或精确路径；关闭后恢复默认移动。</p>
        </div>
        <PermissionRow
          v-for="permission in current.permissions"
          :key="permission.key"
          :name="permission.key"
          :info="permission"
          :allow-auto-approve="current.automation?.autoApprove === permission.key"
          :mode="pluginPermissionMode(current, permission.key)"
          :busy="busy || permissionBusy || featureBusy || !current.enabled"
          @select="selectPluginPermission(permission.key, $event)"
        />
      </div>
      <div
        v-if="current.learning?.memory?.length || current.learning?.skills?.length"
        class="plugin-learning"
        :data-plugin-learning="current.id"
      >
        <div v-if="current.learning?.memory?.length" class="line feature-line">
          <strong>内置记忆 · {{ current.learning.memory.length }} 条</strong>
          <button
            class="btn"
            data-plugin-reset="memory"
            :disabled="busy || permissionBusy || featureBusy || learningBusy"
            @click="resetPluginLearning(current, 'memory')"
          >
            重置记忆
          </button>
        </div>
        <div v-if="current.learning?.skills?.length" class="line feature-line">
          <strong>内置 SKILL · {{ current.learning.skills.length }} 个</strong>
          <button
            class="btn"
            data-plugin-reset="skill"
            :disabled="busy || permissionBusy || featureBusy || learningBusy"
            @click="resetPluginLearning(current, 'skill')"
          >
            重置SKILL
          </button>
        </div>
        <p>原版保存在插件文件夹中。重置会恢复被修改或删除的内置条目；关闭插件不会删除已保留的记录。</p>
      </div>
      <details v-if="current.prompts.length">
        <summary>注入提示词 · {{ current.prompts.length }} 条</summary>
        <p v-for="(text, i) in current.prompts" :key="i">{{ text }}</p>
      </details>
      <p v-if="current.matches.length" class="warning">
        插件能读取和修改这些普通网页，包括已登录页面，可能发送网页数据。仅启用可信代码。关闭脚本会刷新相关标签页。
      </p>
      <div v-if="confirm === 'enable'" class="line">
        <button class="btn" @click="confirm = undefined">取消</button
        ><button class="btn btn-danger" :disabled="busy" @click="togglePackage(current, true)">
          信任并开启
        </button>
      </div>
      <template v-else-if="confirm === 'remove'">
        <p>将整个 {{ current.folder }} 文件夹及其中所有文件移至回收站？</p>
        <div class="line">
          <button class="btn" @click="confirm = undefined">取消</button
          ><button class="btn btn-danger" :disabled="busy" @click="remove(current)">确认删除</button>
        </div>
      </template>
      <button v-else class="text-btn danger" @click="confirm = 'remove'">删除插件</button>
    </div>
  </section>
  <section v-else class="extensions-view scroll-y">
    <SideHeader title="拓展" />
    <nav class="plugin-tabs">
      <button v-for="t in tabs" :key="t" :aria-pressed="tab === t" @click="switchTab(t)">{{ t }}</button>
    </nav>
    <p v-if="progress" class="note" role="status">
      <i class="fa-solid fa-spinner fa-spin"></i> {{ progress }}
    </p>
    <div class="note" v-if="downloading">
      <template v-if="transfer">
        <progress :value="transfer.total ? transfer.loaded : undefined" :max="transfer.total || 1"></progress>
        <p>{{ transfer.file }} · {{ (transfer.loaded / 1048576).toFixed(2) }} MiB</p>
      </template>
      <button class="text-btn" @click="api.invoke('plugins.cancel')">取消下载</button>
    </div>
    <p v-if="failure" role="alert" class="note danger">{{ failure }}</p>
    <div v-if="tab === '搜索'" class="list">
      <div class="line">
        <select
          aria-label="插件库"
          :value="library"
          @change="changeSource(($event.target as HTMLSelectElement).value)"
        >
          <option value="">官方插件库</option>
          <option v-for="src in state.libraries" :key="src.url" :value="src.url">
            第三方 · {{ src.name }}
          </option>
        </select>
        <button class="text-btn" :disabled="fetching" @click="changeSource(library)">
          <i class="fa-solid fa-rotate-right" :class="{ 'fa-spin': fetching }"></i> 刷新
        </button>
        <button v-if="library" class="text-btn danger" :disabled="busy" @click="forgetSource">移除库</button>
      </div>
      <p v-if="library">{{ library }}</p>
      <p v-if="fetching" role="status">{{ available.length ? '正在后台刷新…' : '正在读取插件库…' }}</p>
      <p v-if="catalogError" role="alert" class="warning">{{ catalogError }}</p>
      <input v-model="search" type="search" placeholder="搜索名称、关键词或简介" aria-label="搜索插件" />
      <article v-for="p in results" :key="p.id" class="result">
        <div class="line">
          <strong>{{ p.name }}</strong>
          <select v-model="versions[p.id]" aria-label="选择版本" :disabled="busy" @change="replacing = ''">
            <option v-for="pin in [...p.versions].reverse()" :key="pin.version" :value="pin.version">
              v{{ pin.version }}
            </option>
          </select>
          <button
            class="btn"
            :disabled="downloading || ['已下载', 'ID 冲突'].includes(caption(p))"
            @click="installed(p.id) ? (replacing = p.id) : install('official', p.id, p)"
          >
            {{ caption(p) }}
          </button>
        </div>
        <p>{{ p.description }}</p>
        <p>
          <small>{{ p.author }} · {{ p.id }} · {{ p.keywords.join(' · ') }}</small>
        </p>
        <p v-if="caption(p) === 'ID 冲突'" class="warning">
          该 ID 已由其他来源使用，不能覆盖。插件作者可在 ID 前加作者或组织名。
        </p>
        <template v-else-if="replacing === p.id && installed(p.id)">
          <p class="warning">
            将 v{{ installed(p.id)?.version }} 的整个文件夹移至回收站，安装 v{{
              chosen(p).version
            }}
            及其依赖。新版本默认关闭。
          </p>
          <div class="line">
            <button class="text-btn" @click="replacing = ''">取消</button
            ><button class="btn" :disabled="downloading" @click="install('official', p.id, p)">
              确认切换
            </button>
          </div>
        </template>
      </article>
      <p v-if="!results.length && !fetching && !catalogError && !failure" class="note">没有匹配的插件</p>
    </div>
    <div v-else-if="tab === '导入'" class="list">
      <div class="line"><strong>从 GitHub 导入</strong></div>
      <p>粘贴公开仓库或插件目录的链接，目录中需包含 plugin.json。</p>
      <form @submit.prevent="install('github', link)">
        <input
          v-model="link"
          aria-label="GitHub 链接"
          type="url"
          required
          placeholder="https://github.com/作者/仓库"
        />
        <button class="btn" :disabled="downloading || !link.trim()">导入插件</button>
      </form>
      <div class="line"><strong>添加第三方插件库</strong></div>
      <p>输入公开的 HTTPS 索引地址，之后可在「搜索」中切换来源。下载会同时获取所需依赖，不会自动授权。</p>
      <form @submit.prevent="addSource()">
        <input
          v-model="newSource"
          aria-label="插件库地址"
          type="url"
          required
          placeholder="https://example.org/index.json"
        />
        <button class="btn" :disabled="adding || !newSource.trim()">
          {{ adding ? '读取中…' : '添加插件库' }}
        </button>
      </form>
      <div class="line"><strong>从本机导入</strong></div>
      <p>将完整的插件文件夹复制到此目录。程序会自动识别，导入后默认关闭。</p>
      <div class="line">
        <button class="btn" :disabled="busy" @click="openFolder">打开插件文件夹</button
        ><button class="text-btn" :disabled="busy" @click="rescan">重新扫描</button>
      </div>
      <p class="warning">只导入可信来源的插件。普通 GitHub 项目和 Chrome 扩展不能直接运行。</p>
    </div>
    <template v-else>
      <div class="list">
        <article v-for="ext in bundled" :key="ext.id" :data-extension="ext.id" class="line">
          <i
            class="logo"
            :class="[extensionLogo(ext)?.family ?? 'fa-solid', ext.icon]"
            :style="{ color: extensionLogo(ext)?.color }"
          ></i>
          <strong :title="ext.name"
            >{{ ext.name }} <small>{{ ext.id === 'classic' ? '官方' : '原生' }}</small>
            <span v-if="ext.id === 'video' && missing" class="warning" :title="warning" :aria-label="warning"
              ><i class="fa-solid fa-triangle-exclamation"></i> 缺少必要组件</span
            >
          </strong>
          <button
            class="extension-settings"
            :class="{ needsSetup: ext.id === 'video' && missing }"
            :aria-label="ext.name + '设置'"
            :title="ext.id === 'video' && missing ? warning : ext.name + '设置'"
            @click="extensionSettings = ext.id"
          >
            <i class="fa-solid fa-gear"></i>
          </button>
          <button
            role="switch"
            :aria-label="ext.name"
            :aria-checked="enabled(store.settings, ext.id)"
            :disabled="busy || blocked(ext.id)"
            :title="blocked(ext.id) ? warning : undefined"
            @click="toggle(ext.id)"
          >
            <span></span>
          </button>
        </article>
        <article
          v-for="p in state.items.filter((e) => e.id !== 'classic')"
          :key="p.id"
          :data-extension="p.id"
          class="line"
        >
          <i class="logo fa-solid fa-puzzle-piece"></i
          ><strong :title="p.name + ' · ' + p.author + ' · ' + p.id"
            >{{ p.name }} <small>{{ p.official ? '官方' : '第三方' }}</small>
            <small v-if="duplicateNames.has(normalized(p.name))" class="identity"
              >{{ p.id }} · {{ p.author }}</small
            >
          </strong>
          <button class="extension-settings" :aria-label="p.name + '设置'" @click="openDetail(p)">
            <i class="fa-solid fa-gear"></i>
          </button>
          <button
            role="switch"
            :aria-label="p.name"
            :aria-checked="p.enabled"
            :disabled="busy"
            @click="togglePackage(p)"
          >
            <span></span>
          </button>
        </article>
      </div>
    </template>
    <p v-for="error in state.errors" :key="error" class="note warning">{{ error }}</p>
    <p v-if="tab === '已下载' && store.ai?.extensionsAllowed" class="note">
      已允许 AI 自行开启拓展，可在「AI 控制 → AI权限管理」撤销。
    </p>
  </section>
</template>

<style scoped>
.plugin-tabs {
  display: flex;
  gap: 4px;
  padding: 3px;
  margin: 4px 14px 8px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--text-3) 11%, transparent);
}
.plugin-tabs button {
  flex: 1;
  padding: 6px;
  border-radius: 8px;
  font-size: 13px;
  color: var(--text-2);
}
.plugin-tabs [aria-pressed='true'] {
  background: var(--accent);
  color: white;
  font-weight: 600;
}
.identity {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  margin: 0;
  color: var(--text-2);
}
small {
  font-size: 11px;
  color: var(--text-3);
  font-weight: 400;
  margin-left: 4px;
}
select {
  max-width: 100%;
  min-width: 0;
  padding: 5px;
  border: 1px solid var(--border);
  border-radius: 6px;
  color: inherit;
  background: var(--bg);
}
progress {
  width: 100%;
  accent-color: var(--accent);
}
input {
  box-sizing: border-box;
  width: 100%;
  padding: 9px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: transparent;
  color: inherit;
  margin-bottom: 8px;
}
.danger {
  color: var(--danger, #d94655);
}
p {
  overflow-wrap: anywhere;
}
.result,
form {
  padding: 6px 0 10px;
}

.extensions-view,
.extension-detail {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
.list,
.intro {
  padding: 6px 14px;
}
.line {
  display: flex;
  align-items: center;
  gap: 9px;
  min-height: 42px;
}
article + article,
.preference {
  border-top: 1px solid var(--border);
}
.plugin-switches {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 8px 0 12px;
  padding: 12px 0;
  border-top: 1px solid var(--border);
  border-bottom: 1px solid var(--border);
}
.feature-line {
  min-height: 26px;
}
.plugin-feature p {
  margin: 0;
  font-size: 12px;
  line-height: 1.65;
}
.plugin-learning {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 8px 0 12px;
  padding: 12px 0;
  border-top: 1px solid var(--border);
  border-bottom: 1px solid var(--border);
}
.plugin-learning p {
  margin: 0;
  font-size: 12px;
  line-height: 1.65;
}
.cadence input { width: 88px; flex: none; }
.logo {
  width: 18px;
  text-align: center;
  font-size: 15px;
  color: var(--accent);
}
strong {
  flex: 1;
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.warning {
  color: var(--warning, #b56b08);
  font-size: 12px;
  font-weight: 600;
}
span.warning {
  padding: 0 2px;
  vertical-align: middle;
}
.extension-settings {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 7px;
  color: var(--text-2);
  font-size: 14px;
}
.extension-settings.needsSetup {
  color: var(--warning);
  background: color-mix(in srgb, #fbbf24 24%, transparent);
}
.extension-settings.needsSetup:hover {
  color: var(--warning);
  background: color-mix(in srgb, #fbbf24 42%, transparent);
}
.extension-settings:hover {
  background: var(--accent-soft);
  color: var(--accent);
}
.intro {
  border-bottom: 1px solid var(--border);
}
p {
  font-size: 13px;
  line-height: 1.65;
  color: var(--text-2);
  margin: 0 0 10px;
}
.note {
  margin: 10px 14px;
  font-size: 12px;
}
[role='switch'] {
  flex: none;
  width: 36px;
  height: 22px;
  padding: 3px;
  border-radius: 22px;
  background: var(--text-3);
  transition: background 0.16s;
}
[role='switch'] span {
  display: block;
  width: 16px;
  height: 16px;
  background: white;
  border-radius: 50%;
  transition: transform 0.16s;
}
[aria-checked='true'] {
  background: var(--accent);
}
[aria-checked='true'] span {
  transform: translateX(14px);
}
button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
[role='switch'] span {
  pointer-events: none;
}
</style>
