<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import type { HistoryEntry } from '@shared/types'
import ExtensionButtons from './ExtensionButtons.vue'
import { activeTab, store, toast, updateSettings } from '../store'

const api = window.api
const inputEl = ref<HTMLInputElement | null>(null)
const draft = ref('')
const focused = ref(false)

const tab = activeTab
const aiAddress = ref<{ id: number; url: string } | null>(null)
onUnmounted(api.on('ai-address', value => { aiAddress.value = value }))
const typingUrl = computed(() => aiAddress.value?.id === tab.value?.id ? aiAddress.value?.url : undefined)
const siteLogin = ref<{ origin: string; saved: boolean } | null>(null)
const panel = ref(false)
const username = ref('')
const password = ref('')
const saving = ref(false)
const mode = ref<'webview2' | 'system'>()
void api.invoke('browser.nativeMode').then(value => { mode.value = value })
async function openNative(): Promise<void> {
  const active = tab.value
  if (!active || active.incognito || !siteLogin.value) return
  try {
    await api.invoke('browser.openNative', active.id, siteLogin.value.origin)
    closeLogin()
  } catch { toast('error', '无法打开独立浏览窗口，请确认当前网页仍然有效') }
}
let siteRequest = 0

function closeLogin(): void {
  panel.value = false
  password.value = username.value = ''
}

async function refreshLogin(): Promise<void> {
  const version = ++siteRequest
  const site = await api.invoke('password.site').catch(() => null)
  if (version === siteRequest) siteLogin.value = site
}

watch(() => [tab.value?.id, tab.value?.url, tab.value?.isLoading, tab.value?.incognito] as const, (current, previous) => {
  if (previous && current.every((v, i) => previous[i] === v)) return
  closeLogin()
  siteRequest++
  siteLogin.value = null
  if (tab.value && !tab.value.incognito && !tab.value.isLoading && !tab.value.isHome) void refreshLogin()
}, { immediate: true })
onUnmounted(api.on('password-changed', refreshLogin))
watch(() => store.settings?.passwordManagerEnabled, enabled => {
  if (!enabled) closeLogin()
  void refreshLogin()
})

async function saveLogin(prepare = false): Promise<void> {
  if (!siteLogin.value || saving.value) return
  saving.value = true
  try {
    await api.invoke(prepare ? 'password.prepare' : 'password.save', siteLogin.value.origin, username.value, password.value)
    toast('success', prepare ? '尚未保存。登录后请在右上角确认' : '已加密保存。再次访问时，点击登录框可选择账号')
    closeLogin()
  } catch {
    toast('error', '保存失败，请检查当前网站与系统安全存储')
  } finally {
    password.value = ''
    saving.value = false
  }
}
const suggestions = ref<HistoryEntry[]>([])
const selected = ref(-1)
let timer: number | undefined
let revision = 0
let editing = false

function dismiss(): void {
  revision++
  window.clearTimeout(timer)
  suggestions.value = []
  selected.value = -1
  editing = false
}

function suggest(): void {
  dismiss()
  const query = inputEl.value?.value.trim()
  if (!query || !focused.value || !tab.value || tab.value.incognito) return
  editing = true
  const token = revision
  timer = window.setTimeout(async () => {
    const rows = await api.invoke('history.suggest', query).catch(() => [])
    if (token === revision) suggestions.value = rows
  }, 100)
}

const off = api.on('history-changed', () => {
  if (editing) suggest()
})
onUnmounted(() => { off(); dismiss() })

function onKey(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape') {
    event.preventDefault()
    if (suggestions.value.length) dismiss()
    else cancel()
    return
  }
  const count = suggestions.value.length
  if (!count || !['ArrowDown', 'ArrowUp'].includes(event.key)) return
  event.preventDefault()
  const step = event.key === 'ArrowDown' ? 1 : -1
  selected.value = selected.value < 0 ? (step > 0 ? 0 : count - 1)
    : (selected.value + step + count) % count
  void nextTick(() => document.getElementById('suggestion-' + selected.value)?.scrollIntoView({ block: 'nearest' }))
}

function choose(url: string): void {
  if (url) api.send('nav.go', url)
  release()
}

/** 地址栏显示的内容；新标签页留空，只显示占位文字。 */
const displayUrl = computed(() => {
  const current = tab.value
  if (current?.historyPage) return 'courseneedme://history'
  return current && !current.isHome ? current.url : ''
})

// 输入过程中不被后台的跳转、重定向打断；失焦后才跟随页面地址。
watch(displayUrl, (url) => {
  if (!focused.value) draft.value = url
})
watch(
  () => store.tabs.activeTabId,
  () => {
    dismiss()
    draft.value = displayUrl.value
  }
)
watch(
  () => store.focusAddressTick,
  async () => {
    dismiss()
    draft.value = displayUrl.value
    await nextTick()
    inputEl.value?.focus()
    inputEl.value?.select()
  }
)

function onFocus(): void {
  draft.value = displayUrl.value
  focused.value = true
  void nextTick(() => inputEl.value?.select())
}

function onBlur(): void {
  dismiss()
  focused.value = false
  draft.value = displayUrl.value
}

/** 交还键盘焦点，让输入的按键（空格、方向键等）继续作用于网页。 */
function release(): void {
  inputEl.value?.blur()
  api.send('view.focus')
}

function submit(): void {
  choose(suggestions.value[selected.value]?.url ?? draft.value.trim())
}

function cancel(): void {
  draft.value = displayUrl.value
  release()
}

const site = computed((): { icon: string; title: string; insecure: boolean } => {
  const url = tab.value?.url ?? ''
  const scheme = url.slice(0, url.indexOf(':'))
  switch (scheme) {
    case 'https':
      return { icon: 'fa-lock', title: '连接安全（HTTPS）', insecure: false }
    case 'http':
      return { icon: 'fa-lock-open', title: '连接不安全（HTTP）', insecure: true }
    case 'file':
      return { icon: 'fa-file', title: '本地文件', insecure: false }
    case 'data':
      return { icon: 'fa-triangle-exclamation', title: '内置页面', insecure: false }
    default:
      return { icon: 'fa-magnifying-glass', title: '搜索或输入网址', insecure: false }
  }
})
</script>

<template>
  <div class="toolbar">
    <button class="icon-btn" title="后退 (Alt+←)" :disabled="!tab?.canGoBack" @click="api.send('nav.back')">
      <i class="fa-solid fa-arrow-left"></i>
    </button>
    <button class="icon-btn" title="前进 (Alt+→)" :disabled="!tab?.canGoForward" @click="api.send('nav.forward')">
      <i class="fa-solid fa-arrow-right"></i>
    </button>
    <button
      v-if="tab?.isLoading"
      class="icon-btn"
      title="停止加载 (Esc)"
      @click="api.send('nav.stop')"
    >
      <i class="fa-solid fa-xmark"></i>
    </button>
    <button v-else class="icon-btn" title="重新加载 (F5)" @click="api.send('nav.reload')">
      <i class="fa-solid fa-rotate-right"></i>
    </button>
    <button class="icon-btn" title="回到新标签页" @click="api.send('nav.home')">
      <i class="fa-solid fa-house"></i>
    </button>

    <form class="omnibox" :class="{ focused: focused || typingUrl }" @submit.prevent="submit">
      <span v-if="tab?.incognito" class="private-label" title="不保存浏览记录，关闭所有无痕页后清除该会话的站点数据。下载和导出的文件会保留。">无痕</span>
      <button v-if="siteLogin" type="button" class="icon-btn login-key" :class="{ saved: siteLogin.saved }"
        :title="siteLogin.saved ? '添加或更新账号' : '记住密码'" :aria-expanded="panel"
        @click="panel ? closeLogin() : panel = true">
        <i class="fa-solid fa-key"></i>
      </button>
      <i class="fa-solid site-icon" :class="[site.icon, { insecure: site.insecure }]" :title="site.title"></i>
      <input
        v-show="!typingUrl"
        ref="inputEl"
        v-model="draft"
        class="omnibox-input"
        placeholder="搜索或输入网址"
        title="网址 (Ctrl+L)"
        spellcheck="false"
        autocomplete="off"
        @focus="onFocus"
        @blur="onBlur"
        role="combobox"
        aria-label="搜索或输入网址"
        aria-autocomplete="list"
        aria-controls="address-suggestions"
        :aria-expanded="!!suggestions.length"
        :aria-activedescendant="selected >= 0 ? 'suggestion-' + selected : undefined"
        @input="suggest"
        @keydown="onKey"
      />
      <span v-if="typingUrl" class="ai-address" dir="ltr">{{ typingUrl }}</span>
    </form>
    <ExtensionButtons position="before-history" />
    <button type="button" class="icon-btn open-history" title="浏览记录 (Ctrl+H)" aria-label="浏览记录"
      :aria-pressed="!!tab?.historyPage" @click="api.send('history.toggle')">
      <i class="fa-solid fa-clock-rotate-left"></i>
    </button>

    <ExtensionButtons position="after-history" />
    <button type="button" class="icon-btn viewport-menu" :disabled="!!tab?.historyPage" aria-label="页面显示设置" title="页面缩放、比例与分辨率"
      aria-haspopup="menu" @click="api.send('view.menu')">
      <i class="fa-solid fa-ellipsis-vertical"></i>
    </button>
    <i v-if="tab?.isLoading" class="loading-bar"></i>
  </div>
  <form v-if="panel && siteLogin" class="login-panel" autocomplete="off" @submit.prevent="saveLogin()" @keydown.esc.prevent="closeLogin">
    <div><strong>{{ siteLogin.saved ? '添加或更新账号' : '记住密码' }}</strong> · {{ siteLogin.origin }}</div>
    <template v-if="store.settings?.passwordManagerEnabled">
    <input v-model="username" aria-label="账号" placeholder="账号或邮箱" required maxlength="512" autocomplete="off" />
    <input v-model="password" aria-label="密码" placeholder="密码" type="password" required maxlength="4096" autocomplete="new-password" />
    <button class="btn btn-primary" :disabled="saving || !username.trim() || !password">保存并填充</button>
    <button type="button" class="btn prepare-login" :disabled="saving || !username.trim() || !password" @click="saveLogin(true)">填充，登录后询问保存</button>
    <button type="button" class="btn" @click="closeLogin">取消</button>
    <small>在当前标签页登录请用上方输入框。同名账号会更新密码。</small>
    </template>
    <template v-else>
      <button type="button" class="btn btn-primary" @click="updateSettings({ passwordManagerEnabled: true })">开启密码管理</button>
      <small>在普通 HTTPS 标签页使用账号选择和登录后保存。开启后可在设置中关闭。</small>
    </template>
    <div v-if="mode && siteLogin.origin.startsWith('https://')" class="native-option">
      <button type="button" class="btn open-native" @click="openNative">
        <i class="fa-solid fa-arrow-up-right-from-square"></i>
        {{ mode === 'webview2' ? '原生浏览窗口' : '在系统浏览器打开' }}
      </button>
      <span>在网页中直接输入，由浏览器提示保存。独立窗口不共享登录状态，不支持视频检测。建议从网站首页打开。</span>
    </div>
  </form>
  <!-- 原生网页视图在渲染层之上，给建议列表留出实际布局空间。 -->
  <div v-show="suggestions.length" id="address-suggestions" role="listbox" aria-label="浏览记录匹配" @mousedown.prevent>
    <button
      v-for="(row, index) in suggestions"
      :id="'suggestion-' + index"
      :key="row.id"
      class="suggestion"
      role="option"
      tabindex="-1"
      :aria-selected="selected === index"
      :title="row.url"
      @click="choose(row.url)"
    >
      <i class="fa-solid fa-clock-rotate-left"></i>
      <span>{{ row.title || row.url }}</span>
      <small v-if="row.title">{{ row.url }}</small>
      <i v-if="selected === index" class="fa-solid fa-arrow-turn-down"></i>
    </button>
  </div>
</template>

<style scoped>
.open-history { margin-left: 6px; flex: none; }
.open-history[aria-pressed="true"] { color: var(--accent); background: var(--accent-soft); }
.login-key.saved { color: var(--accent); }
.login-panel .native-option { display: flex; align-items: center; gap: 12px; border-top: 1px solid var(--border); padding-top: 9px; font-size: 12px; color: var(--text-2); }
.login-panel { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 10px 18px; background: var(--toolbar-bg); border-bottom: 1px solid var(--border); }
.login-panel div, .login-panel small { width: 100%; overflow-wrap: anywhere; }
.login-panel small { color: var(--text-2); }
.login-panel input { background: var(--input-bg); color: var(--text); border: 1px solid var(--border); padding: 7px; border-radius: 6px; }
#address-suggestions {
  background: var(--toolbar-bg);
  max-height: 35vh;
  overflow-y: auto;
  padding: 0 8px 6px 144px;
  border-bottom: 1px solid var(--border);
}
.suggestion {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  height: 36px;
  padding: 0 14px;
  border-radius: 8px;
  text-align: left;
  color: var(--text);
}
.suggestion:hover { background: var(--hover); }
.suggestion[aria-selected=true] { background: var(--accent-soft); color: var(--accent); }
.suggestion span, .suggestion small { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.suggestion span { max-width: 48%; flex-shrink: 0; }
.suggestion small { flex: 1; }
.suggestion small, .suggestion i { font-size: 12px; color: var(--text-2); }
.private-label { background: #6943ac; color: white; border-radius: 5px; padding: 2px 7px; font-size: 12px; white-space: nowrap; }
.toolbar {
  position: relative;
  display: flex;
  align-items: center;
  gap: 2px;
  height: 44px;
  padding: 0 8px;
  background: var(--toolbar-bg);
}

.omnibox {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  height: 32px;
  margin-left: 8px;
  padding: 0 6px 0 12px;
  border-radius: 16px;
  background: var(--hover);
  transition:
    background-color 0.15s,
    box-shadow 0.15s;
}

.omnibox:hover {
  background: var(--active);
}

.omnibox.focused {
  background: var(--input-bg);
  box-shadow:
    0 0 0 1px var(--accent),
    var(--shadow);
}

.site-icon {
  margin-right: 8px;
  color: var(--text-3);
  font-size: 12px;
}

.site-icon.insecure {
  color: var(--warning);
}

.omnibox-input {
  flex: 1;
  min-width: 0;
  height: 100%;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text);
  font-size: 13.5px;
}

.ai-address {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  font-size: 13.5px;
  animation: reveal-address 380ms steps(24) both;
}
@keyframes reveal-address {
  from { clip-path: inset(0 100% 0 0); }
  to { clip-path: inset(0); }
}

.omnibox-input::placeholder {
  color: var(--text-3);
}

/* 加载中：地址栏下方一条来回滑动的细线。 */
.loading-bar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2px;
  overflow: hidden;
  pointer-events: none;
}

.loading-bar::before {
  content: '';
  display: block;
  width: 36%;
  height: 100%;
  border-radius: 2px;
  background: var(--accent);
  animation: slide 1.1s ease-in-out infinite;
}
@container (max-width: 520px) {
  .toolbar { padding: 0 4px; gap: 0; }
  .toolbar > .icon-btn { width: 26px; flex: none; }
  .omnibox { margin-left: 2px; padding: 0 5px; }
  .open-history { margin-left: 2px; }
  .private-label { padding: 2px 4px; }
  #address-suggestions { padding-left: 8px; }
}
</style>
