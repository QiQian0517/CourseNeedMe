<script setup lang="ts">
import AiMark from './AiMark.vue'
import { computed, ref, watch, onMounted, onUnmounted, nextTick } from 'vue'
import type { SidebarView } from '@shared/types'
import { activePanels, videoPages, videoCounts, setSidebarOpen, setView, store } from '../store'

const videoPage=ref<'videos'|'downloads'|'transcribe'>('videos')
watch(()=>store.view,view=>{
  if(view==='videos'||view==='downloads'||view==='transcribe')videoPage.value=view
},{immediate:true,flush:'sync'})
const ITEMS = computed<{ id: SidebarView; icon: string; label: string }[]>(() => [
  { id: 'ai', icon: '', label: 'AI 控制' },
  { id: 'extensions', icon: 'fa-puzzle-piece', label: '拓展' },
  ...activePanels.value.filter(p=>p.owner!=='video'||p.id==='videos').map(p=>p.owner==='video'
    ? {id:videoPage.value,icon:p.icon,label:'视频理解'} : p)
])

const rail=ref<HTMLElement>()
const trigger=ref<HTMLButtonElement>()
const popup=ref<HTMLElement>()
const height=ref(0)
const expanded=ref(false)
let resize:ResizeObserver
let temporary=false
const visibleCount=computed(()=>{
  // Reserve room for the more button, fixed bottom actions and the divider.
  const reserved=4+(store.settings?.developerMode?1:0)
  const slots=Math.max(1,Math.floor((height.value-11)/46)-reserved)
  return ITEMS.value.length-2<=slots?ITEMS.value.length:2+slots-1
})
const shown=computed(()=>ITEMS.value.slice(0,visibleCount.value))
const hidden=computed(()=>ITEMS.value.slice(visibleCount.value))
const selected=computed(()=>store.sidebarOpen&&hidden.value.some(p=>p.id===store.view))
function closeMenu(restoreFocus=false){
  if(!expanded.value)return
  expanded.value=false
  if(temporary)setSidebarOpen(false)
  temporary=false
  if(restoreFocus)trigger.value?.focus()
}
async function toggleMenu(){
  if(expanded.value)return closeMenu(true)
  // The native web view covers the renderer when the sidebar is collapsed.
  temporary=!store.sidebarOpen
  if(temporary)setSidebarOpen(true)
  expanded.value=true
  await nextTick()
  popup.value?.querySelector('button')?.focus()
}
function choose(id:SidebarView){
  temporary=false
  closeMenu(true)
  setView(id,{forceOpen:true})
}
function outside(e:Event){
  if(!expanded.value||!(e.target instanceof Node))return
  if(!trigger.value?.contains(e.target)&&!popup.value?.contains(e.target))closeMenu()
}
function blur(){closeMenu()}
watch(()=>hidden.value.map(p=>p.id).join(','),()=>closeMenu())
watch(()=>store.view,()=>{temporary=false;closeMenu()})
onMounted(()=>{
  resize=new ResizeObserver(([entry])=>{height.value=entry.contentRect.height})
  resize.observe(rail.value!)
  document.addEventListener('pointerdown',outside,true)
  document.addEventListener('focusin',outside)
  window.addEventListener('blur',blur)
})
onUnmounted(()=>{
  resize.disconnect()
  document.removeEventListener('pointerdown',outside,true)
  document.removeEventListener('focusin',outside)
  window.removeEventListener('blur',blur)
})

function badgeOf(id: SidebarView): string | null {
  if(!videoPages.value.some(page=>page.id===id))return null
  const {videos,downloads,transcribe}=videoCounts.value
  const count=downloads+transcribe||videos
  return count > 0 ? (count > 99 ? '99+' : String(count)) : null
}
</script>

<template>
  <nav ref="rail" class="activity-bar" @keydown.esc="closeMenu(true)">
    <template v-for="item in shown" :key="item.id">
      <button
        class="entry"
        :class="{ active: store.sidebarOpen && store.view === item.id }"
        :title="item.label"
        :aria-label="item.label"
        @click="setView(item.id)"
      >
        <AiMark v-if="item.id === 'ai'" />
        <i v-else class="fa-solid" :class="item.icon"></i>
        <span v-if="badgeOf(item.id)" class="badge">{{ badgeOf(item.id) }}</span>
      </button>

      <span v-if="item.id==='extensions'" class="divider" role="separator"></span>
    </template>

    <button v-if="hidden.length" ref="trigger" class="entry more" :class="{active:selected}"
      title="更多拓展" aria-label="更多拓展" :aria-expanded="expanded" aria-controls="extra-plugins"
      @click="toggleMenu">
      <i class="fa-solid fa-ellipsis" aria-hidden="true"></i>
    </button>
    <div v-if="expanded && hidden.length" id="extra-plugins" ref="popup" class="extra-plugins" role="group" aria-label="其他拓展">
      <button v-for="p in hidden" :key="p.id" :aria-pressed="store.view===p.id" @click="choose(p.id)">
        <i class="fa-solid" :class="p.icon" aria-hidden="true"></i>
        {{ p.label }}<small v-if="badgeOf(p.id)">{{ badgeOf(p.id) }}</small>
      </button>
    </div>
    <span class="spacer"></span>

    <button v-if="store.settings?.developerMode" class="entry" title="开发者选项" aria-label="开发者选项"
      :class="{ active: store.sidebarOpen && store.view === 'developer' }" @click="setView('developer')">
      <i class="fa-solid fa-code"></i>
    </button>
    <button class="entry" title="设置" aria-label="设置"
      :class="{ active: store.sidebarOpen && store.view === 'settings' }" @click="setView('settings')">
      <i class="fa-solid fa-gear"></i>
    </button>
    <button
      class="entry"
      :title="store.sidebarOpen ? '收起侧边栏' : '展开侧边栏'"
      @click="setSidebarOpen(!store.sidebarOpen)"
    >
      <i class="fa-solid" :class="store.sidebarOpen ? 'fa-angles-right' : 'fa-angles-left'"></i>
    </button>
  </nav>
</template>

<style scoped>
.activity-bar {
  position: relative;
  flex: none;
  display: flex;
  flex-direction: column;
  align-items: center;
  width: var(--activity-width);
  background: var(--activity-bg);
}

.entry {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--activity-width);
  height: 46px;
  color: var(--activity-fg);
  font-size: 21px;
  transition:
    background-color 0.12s,
    color 0.12s;
}

.entry:hover {
  background: var(--activity-hover-bg);
  color: var(--activity-fg-active);
}

/* 与 VS Code 一致：当前页面的图标亮起，并在朝向内容的一侧亮出一条竖线。 */
.entry.active {
  color: var(--activity-fg-active);
}

.entry.active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 8px;
  bottom: 8px;
  width: 2px;
  background: var(--activity-fg-active);
}

.badge {
  position: absolute;
  top: 5px;
  right: 6px;
  min-width: 17px;
  height: 17px;
  padding: 0 4px;
  border-radius: 9px;
  background: #3f93f4;
  color: #ffffff;
  font-size: 11px;
  font-weight: 700;
  line-height: 17px;
  text-align: center;
}

.divider {
  flex: 0 0 1px;
  width: 60%;
  margin: 5px 0;
  background: color-mix(in srgb, var(--activity-fg-active) 28%, transparent);
}

.extra-plugins {
  position: absolute;
  z-index: 20;
  right: calc(100% + 6px);
  bottom: min(92px,25%);
  max-height: calc(75% - 10px);
  overflow-y: auto;
  width: 196px;
  padding: 5px;
  background: var(--panel-bg);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: 0 6px 22px #0003;
}
.extra-plugins button {
  display:flex;
  align-items:center;
  gap:10px;
  width:100%;
  padding:10px;
  border-radius:6px;
  font-size:13px;
  color:var(--text);
  text-align:left;
}
.extra-plugins button:hover,.extra-plugins button[aria-pressed=true] {
  background:color-mix(in srgb,var(--accent) 10%,transparent);
  color:var(--accent);
}
.extra-plugins i {width:18px;text-align:center}
.extra-plugins small {margin-left:auto}
.spacer {
  flex: 1;
}
</style>
