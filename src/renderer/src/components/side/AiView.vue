<script setup lang="ts">
import PasswordVault from './PasswordVault.vue'
import { onUnmounted } from 'vue'
import AiMark from '../AiMark.vue'
import { computed, ref, watch } from 'vue'
import type { AiAction } from '@shared/types'
import { store, toast, errorMessage, updateSettings } from '../../store'
import SideHeader from './SideHeader.vue'

const ai = computed(() => store.ai!)
const tab = computed(() => store.tabs.tabs.find((t) => t.id === store.tabs.activeTabId))
const warning = ref(false)
const once = computed(() => ai.value.oneTimeTab !== null)
watch(
  () => [ai.value.url, ai.value.fullVault, store.settings?.passwordManagerEnabled].join('|'),
  () => {
    warning.value = false
  }
)
const origin = computed(() => {
  const t = tab.value
  if (!t || t.isHome || t.incognito) return ''
  try {
    const u = new URL(t.url)
    return /^https?:$/.test(u.protocol) ? u.origin : ''
  } catch {
    return ''
  }
})
const busy = ref(false)
const accounts = ref<{ id: number; username: string; description: string; wildcard: boolean }[]>([])
const selected = ref(0)
const copied = ref('')
watch(() => ai.value.url, () => { copied.value = '' })
let revision = 0
async function refresh() {
  const version = ++revision
  accounts.value = []
  selected.value = 0
  if (!origin.value || !store.settings?.passwordManagerEnabled || ai.value.fullVault) return
  try {
    const list = await window.api.invoke('ai.accounts')
    if (version === revision) {
      accounts.value = list
      selected.value = list[0]?.id ?? 0
    }
  } catch {
    if (version === revision) toast('error', '无法访问本机密码箱')
  }
}
watch(
  () =>
    [
      tab.value?.id,
      tab.value?.url,
      tab.value?.isLoading,
      ai.value.url,
      ai.value.fullVault,
      store.settings?.passwordManagerEnabled
    ].join('|'),
  refresh,
  { immediate: true }
)
onUnmounted(window.api.on('password-changed', refresh))
async function change(action: AiAction, id = tab.value?.id, value?: number) {
  if (busy.value) return
  busy.value = true
  try {
    store.ai = await window.api.invoke('ai.change', action, id, value)
  } catch (e) {
    toast('error', errorMessage(e))
  } finally {
    busy.value = false
  }
}
async function copy(value: string, label: string) {
  try {
    await navigator.clipboard.writeText(value)
    copied.value = label
    setTimeout(() => {
      if (copied.value === label) copied.value = ''
    }, 1800)
  } catch {
    toast('error', '复制失败，请手动选择文字')
  }
}
</script>

<template>
  <section v-if="ai" class="ai-view scroll-y">
    <SideHeader title="AI 控制" subtitle="连接本机 Codex、Claude Code 等 AI 工具" />
    <div class="body">
      <section class="connection" :class="{ live: ai.url }">
        <div class="line">
          <span class="logo"><AiMark /></span>
          <div class="grow">
            <strong>{{ ai.pauseReason === 'manual' ? '手动暂停 · 到期终止服务' : ai.pauseReason ? '用户操作中 · 暂停 15 秒' : ai.url ? '本机服务已开启' : '本机服务已关闭' }}</strong>
            <p>{{ ai.url ? ai.url : '仅本次运行有效，重启后自动关闭' }}</p>
          </div>
          <button
            class="toggle" data-ai-control
            role="switch"
            aria-label="启用 AI 控制"
            :aria-checked="!!ai.url"
            :disabled="busy"
            @click="change(ai.url ? 'stop' : 'start', 0)"
          >
            <span></span>
          </button>
        </div>
        <p v-if="ai.pauseReason">当前仅允许读取。{{ ai.pauseReason === 'manual' ? '暂停满两分钟后自动关闭服务。' : '最后一次操作 15 秒后自动恢复。' }}</p>
        <button v-if="ai.pauseReason === 'interrupted'" class="btn" data-ai-control @click="change('pause', 0)">转为手动暂停</button>
        <p v-if="ai.url && !ai.url.endsWith(':17890')" class="port-tip">
          默认端口不可用，已自动切换。请重新复制提示词或 MCP 地址。
        </p>
        <p class="notice">
          开启后，AI
          可读取和操作所有普通标签页，包括已登录的网站。可直接点击、提交表单、截帧、转写和下载。无痕页除外。
        </p>
        <div v-if="ai.tokens" class="token-stats">
          <strong>最近一次转写检索</strong>
          <p>范围内正文 {{ ai.tokens.source.toLocaleString() }} → 本页 {{ ai.tokens.returned.toLocaleString() }} Token</p>
          <p>{{ ai.tokens.encoding }} · 不含时间戳、图片和工具开销</p>
        </div>
        <p v-if="ai.url">{{ ai.last ? '最近调用 · ' + ai.last : '等待本机工具连接' }}</p>
      </section>
      <section>
        <h3>接入指南</h3>
        <ol>
          <li>开启上方服务，无需逐页授权。</li>
          <li>复制接入提示词，粘贴到能执行本机命令的 AI 工具中，附上你的任务。</li>
          <li>需要登录时，可在下方单独授权密码箱。</li>
        </ol>
        <div v-if="ai.url" class="prompt">{{ ai.prompt }}</div>
        <button class="btn btn-primary copy-prompt" :disabled="!ai.url" @click="copy(ai.prompt, 'prompt')">
          <i class="fa-solid" :class="copied === 'prompt' ? 'fa-check' : 'fa-copy'"></i
          >{{ copied === 'prompt' ? '已复制' : '复制接入提示词' }}
        </button>
        <details v-if="ai.url">
          <summary>手动配置 MCP / HTTP</summary>
          <p>用本机命令行执行 <code>curl {{ ai.url }}/</code> 获取接入说明。读取 authentication.tokenFile 指向的文件进行 Bearer 认证。MCP 选择 Streamable HTTP。服务关闭后令牌失效。</p>
          <div class="line">
            <code>{{ ai.url }}/mcp</code
            ><button class="btn" @click="copy(ai.url + '/mcp', 'mcp')">
              {{ copied === 'mcp' ? '已复制' : '复制地址' }}
            </button>
          </div>
          <code>GET {{ ai.url }}/api/v1/tools</code>
        </details>
      </section>
      <section>
        <div class="line">
          <h3 class="grow"><i class="fa-solid fa-key"></i> 密码箱</h3>
          <strong :class="{ danger: ai.fullVault }">{{
            ai.fullVault ? '完全授权' : ai.vaultOrigin ? '网站已授权' : once ? '已授权一次' : '未授权'
          }}</strong>
        </div>
        <p>AI 只能看到匹配项的描述和序号。密码由本机填入网页，不通过接口返回。</p>
        <PasswordVault />
        <template v-if="!store.settings?.passwordManagerEnabled">
          <button class="btn" @click="updateSettings({passwordManagerEnabled:true})">开启密码管理</button>
        </template>
        <template v-else>
          <button
            v-if="once || ai.fullVault || ai.vaultOrigin"
            class="btn btn-danger revoke-vault"
            :disabled="busy"
            @click="change('resetVault')"
          >
            撤销密码箱授权
          </button>
          <p v-if="ai.fullVault" class="danger">
            允许持续使用所有匹配账号，关闭服务或重启后仍保留授权，直到撤销或关闭密码管理。新增记录也会生效。
          </p>
          <template v-else>
            <p v-if="ai.vaultOrigin">已记住 {{ ai.vaultOrigin }} 的指定账号。重新授权会替换原授权。</p>
            <strong>安全授权</strong>
            <p>{{ origin || '请先打开登录网页' }} · 仅指定账号</p>
            <select v-if="accounts.length" v-model="selected" class="select" aria-label="选择授权账号">
              <option v-for="a in accounts" :key="a.id" :value="a.id">
                {{ a.username }} {{ a.description }} {{ a.wildcard ? '（任意域名）' : '' }}
              </option>
            </select>
            <p v-else>当前网站暂无匹配账号。</p>
            <button
              class="btn btn-primary site-vault"
              :disabled="busy || !selected || !!tab?.isLoading"
              @click="change('siteVault', tab?.id, selected)"
            >记住此网站和账号</button>
            <p>允许在此网站反复填充，关闭服务或重启后仍有效。也可以只授权当前页一次。</p>
            <button
              class="btn vault"
              :disabled="busy || !selected || !!tab?.isLoading"
              @click="change('vault', tab?.id, selected)"
            >
              {{ once ? '重新授权一次' : '授权 AI 填充一次' }}
            </button>
            <strong>完全授权</strong>
            <p>所有普通标签页可反复使用符合域名限制的密码，不再逐次确认。</p>
            <button
              v-if="!warning"
              class="btn btn-danger full-vault"
              :disabled="busy"
              @click="warning = true"
            >
              开启完全授权…
            </button>
            <div v-else class="warning" role="alert">
              <strong>完全授权有账号泄露风险</strong>
              <p>
                AI 可以代你登录、提交表单并操作账号。目标网站能读取填入的密码。未限定域名的密码可能被填入任意 HTTPS
                网站，包括仿冒网站。授权跨重启保留，后续连接的客户端也可使用。请仅授权可信客户端。
              </p>
              <div class="line">
                <button class="btn cancel-full" @click="warning = false">取消</button>
                <button class="btn btn-danger confirm-full" :disabled="busy" @click="change('fullVault')">
                  了解风险并完全授权
                </button>
              </div>
            </div>
          </template>
        </template>
      </section>
      <section>
        <h3>其他授权</h3>
        <div class="line">
          <strong class="grow">允许 AI 查看浏览记录</strong>
          <button class="toggle history-toggle" role="switch" aria-label="允许 AI 查看浏览记录"
            :aria-checked="ai.historyAllowed" :disabled="busy"
            @click="change(ai.historyAllowed ? 'denyHistory' : 'allowHistory', 0)">
            <span></span>
          </button>
        </div>
        <p>{{ ai.historyAllowed ? '已授权' : '未授权' }} · 允许查看和搜索普通浏览记录，包括标题、网址和访问时间。关闭服务或重启后仍保留授权，可随时撤销。</p>
        <div class="line">
          <strong class="grow">允许 AI 开启和下载拓展</strong>
          <button class="toggle extensions-toggle" role="switch" aria-label="允许 AI 开启和下载拓展"
            :aria-checked="ai.extensionsAllowed" :disabled="busy"
            @click="change(ai.extensionsAllowed ? 'denyExtensions' : 'allowExtensions', 0)">
            <span></span>
          </button>
        </div>
        <p>{{ ai.extensionsAllowed ? '已授权' : '未授权' }} · 允许 AI 开启已关闭的原生拓展、下载和切换转写模型。工具、插件暂未开放。下载会占用流量和磁盘空间。授权跨重启保留，撤销后暂停 AI 发起的下载。</p>
        <div v-for="model in store.transcribe.models.filter(m => m.aiDownload)" :key="model.id">
          {{ model.label }}
          <progress class="ai-model-progress" :max="model.sizeBytes" :value="model.received"></progress>
        </div>
      </section>
      <details v-if="ai.url && ai.stats">
        <summary>本次控制统计 · {{ ai.stats.calls }} 次调用</summary>
        <p>失败 {{ ai.stats.failed }} 次 · 平均 {{ Math.round(ai.stats.ms / Math.max(1,ai.stats.calls)) }} ms</p>
        <p>返回 {{ ai.stats.chars.toLocaleString() }} 字符 · 约 {{ ai.stats.tokens.toLocaleString() }} 文字 Token（粗估，非计费值）</p>
        <p>图片 {{ ai.stats.images }} 张 · {{ (ai.stats.imageBytes/1048576).toFixed(2) }} MiB · 网页截图 {{ ai.stats.pixels.toLocaleString() }} 像素</p>
        <p>手动暂停 {{ ai.stats.manual }} 次 · 操作打断 {{ ai.stats.interrupted }} 次</p>
      </details>
      <details v-if="ai.url && ai.recent.length">
        <summary>最近调用（仅记录工具名与标签页）</summary>
        <p v-for="(line, i) in ai.recent" :key="i">{{ line }}</p>
      </details>
      <p>
        普通页面沿用你的登录状态。内容和截图可能被发送至 AI
        服务商。本机能读取令牌文件的程序也能调用接口，用完请关闭。
      </p>
    </div>
  </section>
</template>

<style scoped>
.token-stats { margin-top:10px; padding:10px; background:var(--panel-head-bg); border-radius:8px; font-size:12px }
.port-tip {color:var(--accent);font-weight:600}
.warning {
  display: grid;
  gap: 10px;
  padding: 10px;
  background: var(--danger-soft);
  border-radius: 8px;
}
.warning strong,
.danger {
  color: var(--danger);
}
.warning .line {
  flex-wrap: wrap;
}
.ai-view {
  height: 100%;
  background: var(--panel-bg);
  color: var(--text);
  font-size: 13px;
}
.body {
  padding: 12px;
  display: grid;
  gap: 12px;
  grid-template-columns: minmax(0, 1fr);
}
.body > section {
  background: var(--panel-head-bg);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 14px;
  display: grid;
  gap: 10px;
  grid-template-columns: minmax(0, 1fr);
}
h3,
p,
ol {
  margin: 0;
}
h3 {
  font-size: 14px;
}
h3 i {
  margin-right: 5px;
  color: var(--text-2);
}
p,
ol,
summary,
code,
.prompt {
  line-height: 1.65;
  font-size: 12px;
  color: var(--text-2);
  overflow-wrap: anywhere;
}
ol {
  padding-left: 20px;
}
li + li {
  margin-top: 6px;
}
li::marker {
  font-weight: bold;
  color: var(--accent);
}
.line,
label {
  display: flex;
  align-items: center;
  gap: 9px;
}
label {
  cursor: pointer;
}
input {
  margin: 0;
  accent-color: var(--accent);
}
.grow {
  flex: 1;
  min-width: 0;
}
.logo {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 10px;
  background: var(--accent-soft);
  color: var(--accent);
  font-size: 18px;
}
.live strong {
  color: var(--success);
}
.body .live {
  border-color: var(--success);
}
.toggle {
  width: 38px;
  height: 22px;
  flex: none;
  border: none;
  padding: 3px;
  background: var(--text-3);
  border-radius: 12px;
  cursor: pointer;
}
.toggle span {
  display: block;
  background: white;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  transition: transform 0.15s;
}
.toggle[aria-checked="true"] {
  background: var(--accent);
}
.toggle[aria-checked="true"] span {
  transform: translateX(16px);
}
.notice {
  border-top: 1px solid var(--border);
  padding-top: 9px;
}
.prompt {
  white-space: pre-wrap;
  padding: 10px;
  background: var(--panel-bg);
  border-radius: 6px;
  max-height: 110px;
  overflow: auto;
}
.prompt,
code {
  user-select: text;
}
summary {
  cursor: pointer;
  color: var(--accent);
}
details > * + * {
  margin-top: 8px;
}
.copy-prompt,
.vault {
  width: 100%;
  justify-content: center;
  min-height: 34px;
}
button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
