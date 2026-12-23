<script setup lang="ts">
import { ref } from 'vue'
import { extensions, extensionLogo, enabled, type ExtensionId } from '@shared/extensions'
import { settingsViews } from '../../extensions'
import { store, extensionSettings, toast, errorMessage } from '../../store'
import SideHeader from './SideHeader.vue'

const busy = ref(false)
async function toggle(id: ExtensionId) {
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
  <component v-if="extensionSettings && enabled(store.settings, extensionSettings)"
    :is="settingsViews[extensionSettings]" @back="extensionSettings = null" />
  <section v-else class="extensions-view scroll-y">
    <SideHeader title="拓展" subtitle="原生拓展随应用安装，无需单独下载" />
    <article v-for="ext in extensions" :key="ext.id" :data-extension="ext.id">
      <header>
        <i :class="[extensionLogo(ext)?.family ?? 'fa-solid', ext.icon]" :style="{ color: extensionLogo(ext)?.color }"></i>
        <strong>{{ ext.name }}</strong>
        <small>原生</small>
        <button role="switch" :aria-label="ext.name" :aria-checked="enabled(store.settings, ext.id)"
          :disabled="busy" @click="toggle(ext.id)"><span></span></button>
      </header>
      <p>{{ ext.description }}</p>
      <footer>
        <span>{{ enabled(store.settings, ext.id) ? '已开启' : '已关闭' }}</span>
        <small v-if="!settingsViews[ext.id]">仅供 AI 使用</small>
        <button v-else class="text-btn extension-settings" :disabled="!enabled(store.settings, ext.id)"
          @click="extensionSettings = ext.id"><i class="fa-solid fa-gear"></i> 设置</button>
      </footer>
      <p v-if="ext.id === 'video'" class="note">关闭后隐藏相关侧栏，暂停下载，停止转写和截帧，并清理临时录制。模型与记录保留。</p>
    </article>
    <p v-if="store.ai?.extensionsAllowed" class="note">你已授权 AI 自行开启拓展，可在「AI 控制 → 权限管理」撤销。</p>
  </section>
</template>

<style scoped>
.extensions-view { flex: 1; min-height: 0; }
article { margin: 14px; padding: 15px; border: 1px solid var(--border); border-radius: 10px; background: var(--panel-bg); }
header,footer { display: flex; align-items: center; gap: 8px; }
header i,small { color: var(--accent); }
header i.fa-brands { color: var(--text-2); }
header i { font-size: 17px; }
small { font-size: 11px; background: var(--accent-soft); border-radius: 4px; padding: 2px 5px; }
p,footer { font-size: 13px; line-height: 1.65; color: var(--text-2); }
footer { justify-content: space-between; border-top: 1px solid var(--border); padding-top: 10px; }
.note { margin: 12px 17px; font-size: 12px; }
[role=switch] { margin-left: auto; width: 36px; padding: 3px; border-radius: 22px; background: var(--text-3); }
[role=switch] span { display:block; width:15px; height:15px; background:white; border-radius:50%; transition:transform .16s; }
[aria-checked=true] { background:var(--accent); }
[aria-checked=true] span { transform:translateX(15px); }
button:disabled { opacity:.5; cursor:default; }
</style>
