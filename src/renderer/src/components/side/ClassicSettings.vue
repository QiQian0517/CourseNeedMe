<script setup lang="ts">
import { computed } from 'vue'
import { activeTab, store, errorMessage, toast } from '../../store'
import SideHeader from './SideHeader.vue'
defineEmits(['back'])
const origin = computed(() => {
  const tab = activeTab.value
  return tab && !tab.incognito && /^https?:/.test(tab.url) ? new URL(tab.url).origin : ''
})
const sites = computed(() => store.settings?.classicSites ?? [])
async function site(url: string, allow: boolean) {
  try { store.settings = await window.api.invoke('classic.site', url, allow) }
  catch (e) { toast('error', errorMessage(e)) }
}
async function openLocal() {
  try { await window.api.invoke('classic.open') }
  catch (e) { toast('error', errorMessage(e)) }
}
</script>
<template>
  <section class="classic scroll-y">
    <SideHeader title="旧版网页兼容" subtitle="Ruffle 0.8.0 · 离线可用">
      <button class="text-btn" @click="$emit('back')">返回拓展</button>
    </SideHeader>
    <article>
      <strong>本地 Flash 课件</strong>
      <p>在独立窗口选择 SWF 文件。播放器无法联网，依赖外部资源的课件可能无法完整显示。</p>
      <button class="text-btn" @click="openLocal">打开本地播放器</button>
    </article>
    <article>
      <strong>网页兼容</strong>
      <p>仅为信任的网站启用。自动识别主页面里的 Flash 对象，点击后播放。部分旧脚本、跨域资源和严格限制脚本的网站可能不兼容。</p>
      <p v-if="!origin">请先打开普通网页，隐私标签页不启用兼容功能。</p>
      <button v-else-if="!sites.includes(origin)" class="text-btn" @click="site(origin,true)">为 {{ origin }} 启用</button>
      <p v-if="sites.length">已启用的网站 · 移除或关闭拓展会刷新相关页面</p>
      <div v-for="url in sites" :key="url">{{ url }} <button class="text-btn" @click="site(url,false)">移除</button></div>
    </article>
  </section>
</template>
<style scoped>
.classic { flex: 1; min-height: 0; overflow-wrap: anywhere; }
article { margin: 14px; padding: 16px; background: var(--panel-bg); border: 1px solid var(--border); border-radius: 12px; }
p,div { color: var(--text-2); font-size: 13px; line-height: 1.7; }
div { display:flex; justify-content:space-between; padding:8px 0; }
button { flex-shrink: 0; overflow-wrap: anywhere; }
</style>
