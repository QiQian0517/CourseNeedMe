<script setup lang="ts">
import PermissionRow from './PermissionRow.vue'
import { bulkKeys, permissions, permissionKeys, groupKeys, type Mode } from '@shared/permissions'
import type { InstalledPlugin, PluginState } from '@shared/plugins'
import PasswordVault from './PasswordVault.vue'
import AiMark from '../AiMark.vue'
import { computed, onUnmounted, ref, watch } from 'vue'
import type { AiAction } from '@shared/types'
import { store, toast, errorMessage } from '../../store'
import SideHeader from './SideHeader.vue'

const ai = computed(() => store.ai!)
const tab = computed(() => store.tabs.tabs.find((t) => t.id === store.tabs.activeTabId))
const busy = ref(false)
const copied = ref('')
const pluginState = ref<PluginState>({ items: [], errors: [], libraries: [] })
const syncPlugins = (value: PluginState) => { pluginState.value = value }
onUnmounted(window.api.on('plugins', syncPlugins))
void window.api.invoke('plugins.state').then(syncPlugins).catch(() => {})
watch(() => ai.value.url, () => { copied.value = '' })
function autoApprovePlugin(groupId: string, key: string): InstalledPlugin | undefined {
  const item = pluginState.value.items.find((p) => p.id === groupId)
  return item?.enabled && item.automation?.autoApprove === key ? item : undefined
}
function pluginPermissionMode(groupId: string, key: string): Mode {
  const mode = ai.value.permissions[key] ?? 'off'
  return mode === 'ask' && autoApprovePlugin(groupId, key)?.features.autoApprove ? 'allow' : mode
}
const permissionCount = computed(() => {
  const modes: Mode[] = bulkKeys.map((key) => ai.value.permissions[key] ?? 'off')
  for (const group of ai.value.pluginPermissions) {
    for (const permission of group.permissions)
      modes.push(pluginPermissionMode(group.id, permission.key))
  }
  return { allowed: modes.filter((mode) => mode === 'allow').length, total: modes.length }
})
async function selectMode(key:string,mode:Mode){
  if (busy.value)return
  busy.value=true
  try { store.ai=await window.api.invoke('ai.permission',key,mode) }
  catch(e){toast('error',errorMessage(e))}
  finally{busy.value=false}
}
async function selectPluginPermission(groupId: string, key: string, mode: Mode) {
  const item = autoApprovePlugin(groupId, key)
  if (!item) return selectMode(key, mode)
  if (busy.value) return
  busy.value = true
  try {
    if (mode === 'allow') {
      if ((ai.value.permissions[key] ?? 'off') !== 'ask')
        store.ai = await window.api.invoke('ai.permission', key, 'ask')
      if (!item.features.autoApprove)
        syncPlugins(await window.api.invoke('plugins.feature', item.id, 'autoApprove', true, item.revision))
    } else {
      if (item.features.autoApprove)
        syncPlugins(await window.api.invoke('plugins.feature', item.id, 'autoApprove', false, item.revision))
      if (mode === 'off' || (ai.value.permissions[key] ?? 'off') !== 'ask')
        store.ai = await window.api.invoke('ai.permission', key, mode)
    }
  } catch (e) {
    toast('error', errorMessage(e))
  } finally {
    busy.value = false
  }
}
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
      <section class="permissions" aria-labelledby="permissions-title">
        <div class="line">
          <h3 id="permissions-title" class="grow">AI权限管理</h3>
          <span class="permission-count">已授权 {{ permissionCount.allowed }} / {{ permissionCount.total }}</span>
        </div>
        <PermissionRow name="all" :mode="ai.bulkMode" :busy="busy" @select="selectMode('all',$event)" />
        <section v-for="key in groupKeys" :key="key" class="permission-group" :aria-label="permissions[key].group">
          <h4><i class="fa-solid" :class="'fa-'+permissions[key].icon" aria-hidden="true"></i>{{ permissions[key].group }}</h4>
          <PermissionRow v-for="item in permissionKeys.filter(k=>permissions[k].group===permissions[key].group)"
            :key="item" :name="item" :mode="ai.permissions[item]" :busy="busy" @select="selectMode(item,$event)" />
          <PasswordVault v-if="permissions[key].group==='密码和登录'" />
          <template v-if="key==='extensions'">
            <div v-for="model in store.transcribe.models.filter(m => m.aiDownload)" :key="model.id">
              {{ model.label }}
              <progress class="ai-model-progress" :max="model.sizeBytes" :value="model.received"></progress>
            </div>
          </template>
        </section>
        <section v-for="group in ai.pluginPermissions" :key="group.id" class="permission-group plugin-permissions"
          :aria-label="group.name" :data-plugin-permissions="group.id">
          <h4><i class="fa-solid fa-puzzle-piece" aria-hidden="true"></i>{{ group.name }}</h4>
          <PermissionRow v-for="permission in group.permissions" :key="permission.key" :name="permission.key"
            :info="permission" :allow-auto-approve="!!autoApprovePlugin(group.id, permission.key)"
            :mode="pluginPermissionMode(group.id, permission.key)" :busy="busy"
            @select="selectPluginPermission(group.id, permission.key, $event)" />
        </section>
        <details class="system-limits">
          <summary>系统限制与未开放功能</summary>
          <p>全部权限总开关作用于上方所有内置权限和插件权限。系统身份验证、安全提示和设备选择仍需本人操作。网站屏幕共享、后台提取、安装网页应用、支付处理和受保护媒体许可暂未开放。</p>
        </details>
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
.permission-count {
  font-size: 12px;
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}
.permission-group {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  border-top: 1px solid var(--border);
  padding: 13px 0 3px;
}
.permission-group h4 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 13px;
  color: var(--accent);
}
.permission-group h4 i { width: 15px; text-align: center; }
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
