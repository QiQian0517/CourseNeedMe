<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { extensions, extensionLogo, enabled, type ExtensionId } from '@shared/extensions'
import { settingsViews } from '../../extensions'
import { store, extensionSettings, toast, errorMessage } from '../../store'
import SideHeader from './SideHeader.vue'

const busy = ref(false)
const missing=computed(()=>!store.transcribe.models.some(m=>m.ready&&!m.downloading))
const warning='缺少必要组件，请在设置下载'
const selected = computed(() => extensions.find(ext => ext.id === extensionSettings.value))
const writing = ref<boolean>()
const saving = ref(false)
async function writingPreference(id:ExtensionId, value?:boolean) {
  if(id!=='memory' && id!=='skill')return
  saving.value=true
  try {
    const result=await window.api.invoke('extensions.writing',id,value)
    if(extensionSettings.value===id)writing.value=result
  } catch(err){toast('error',errorMessage(err))}
  finally{saving.value=false}
}
watch(extensionSettings,id=>{
  writing.value=undefined
  if(id)void writingPreference(id)
},{immediate:true})
const blocked=(id:ExtensionId)=>id==='video'&&missing.value&&!enabled(store.settings,id)
async function toggle(id: ExtensionId) {
  if(blocked(id))return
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
  <section v-if="selected" :key="selected.id" class="extension-detail settings-view scroll-y" :data-settings="selected.id">
    <SideHeader :title="selected.name">
      <button class="text-btn" @click="extensionSettings=null"><i class="fa-solid fa-chevron-left"></i> 返回拓展</button>
    </SideHeader>
    <div class="intro">
      <div class="line">
        <strong>启用拓展</strong>
        <button role="switch" :aria-label="selected.name" :aria-checked="enabled(store.settings,selected.id)"
          :disabled="busy || blocked(selected.id)" :title="blocked(selected.id) ? warning : undefined" @click="toggle(selected.id)"><span></span></button>
      </div>
      <p v-if="selected.id==='video'&&missing" class="warning" role="status"><i class="fa-solid fa-triangle-exclamation"></i> {{ warning }}。任选一款转写模型，下载完成后开启。</p>
      <p>{{ selected.description }}</p>
      <p v-if="selected.id==='video'">{{ enabled(store.settings,'video')?'关闭后暂停下载，停止转写和截帧，清理临时录制。模型与记录保留。':'关闭时仍可下载模型和调整下载参数。' }}</p>
      <div v-if="selected.id==='memory'||selected.id==='skill'" class="line preference">
        <strong>允许 AI 新建和更新{{ selected.id==='memory'?'记忆':'技能' }}</strong>
        <button role="switch" aria-label="允许 AI 写入" :aria-checked="!!writing"
          :disabled="saving||writing===undefined" @click="writingPreference(selected.id,!writing)"><span></span></button>
      </div>
    </div>
    <component v-if="settingsViews[selected.id]" :is="settingsViews[selected.id]" />
  </section>
  <section v-else class="extensions-view scroll-y">
    <SideHeader title="拓展" />
    <div class="list">
      <article v-for="ext in extensions" :key="ext.id" :data-extension="ext.id" class="line">
        <i class="logo" :class="[extensionLogo(ext)?.family ?? 'fa-solid',ext.icon]" :style="{color:extensionLogo(ext)?.color}"></i>
        <strong :title="ext.name">{{ ext.name }}
          <span v-if="ext.id==='video'&&missing" class="warning" :title="warning" :aria-label="warning"><i class="fa-solid fa-triangle-exclamation"></i> 缺少必要组件</span>
        </strong>
        <button class="extension-settings" :class="{needsSetup:ext.id==='video'&&missing}"
          :aria-label="ext.name+'设置'" :title="ext.id==='video'&&missing?warning:ext.name+'设置'"
          @click="extensionSettings=ext.id"><i class="fa-solid fa-gear"></i></button>
        <button role="switch" :aria-label="ext.name" :aria-checked="enabled(store.settings,ext.id)"
          :disabled="busy || blocked(ext.id)" :title="blocked(ext.id) ? warning : undefined" @click="toggle(ext.id)"><span></span></button>
      </article>
    </div>
    <p v-if="store.ai?.extensionsAllowed" class="note">已允许 AI 自行开启拓展，可在「AI 控制 → 权限管理」撤销。</p>
  </section>
</template>

<style scoped>
.extensions-view,.extension-detail {flex:1;min-height:0;overflow-y:auto}
.list,.intro{padding:6px 14px}
.line{display:flex;align-items:center;gap:9px;min-height:42px}
article+article,.preference{border-top:1px solid var(--border)}
.logo{width:18px;text-align:center;font-size:15px;color:var(--accent)}
strong{flex:1;font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.warning{color:var(--warning,#b56b08);font-size:12px;font-weight:600}
span.warning{padding:0 2px;vertical-align:middle}
.extension-settings{display:grid;place-items:center;width:28px;height:28px;border-radius:7px;color:var(--text-2);font-size:14px}
.extension-settings.needsSetup{color:var(--warning);background:color-mix(in srgb,#fbbf24 24%,transparent)}
.extension-settings.needsSetup:hover{color:var(--warning);background:color-mix(in srgb,#fbbf24 42%,transparent)}
.extension-settings:hover{background:var(--accent-soft);color:var(--accent)}
.intro{border-bottom:1px solid var(--border)}
p{font-size:13px;line-height:1.65;color:var(--text-2);margin:0 0 10px}
.note{margin:10px 14px;font-size:12px}
[role=switch]{flex:none;width:36px;height:22px;padding:3px;border-radius:22px;background:var(--text-3);transition:background .16s}
[role=switch] span{display:block;width:16px;height:16px;background:white;border-radius:50%;transition:transform .16s}
[aria-checked=true]{background:var(--accent)}
[aria-checked=true] span{transform:translateX(14px)}
button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
button:disabled{opacity:.5;cursor:not-allowed}
[role=switch] span{pointer-events:none}
</style>
