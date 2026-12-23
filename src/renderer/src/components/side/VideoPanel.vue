<script setup lang="ts">
import { panels } from '../../extensions'
import { setView, videoCounts, videoPages } from '../../store'
defineProps<{page:keyof typeof videoCounts.value}>()
const labels={videos:'视频',downloads:'下载',transcribe:'转写'}
</script>
<template>
  <section class="video-panel">
    <nav class="video-pages" aria-label="视频理解">
      <button v-for="p in videoPages" :key="p.id" :data-page="p.id"
        :aria-pressed="page===p.id" :title="p.label"
        @click="setView(p.id,{forceOpen:true})">
        <i class="fa-solid" :class="p.icon" aria-hidden="true"></i>
        {{ labels[p.id] }}
        <small v-if="videoCounts[p.id]">{{ videoCounts[p.id]>99?'99+':videoCounts[p.id] }}</small>
      </button>
    </nav>
    <div class="page"><component :is="panels[page]" /></div>
  </section>
</template>
<style scoped>
.video-panel{display:flex;flex-direction:column;flex:1;min-height:0}
.page{flex:1;min-height:0}
.video-pages{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:3px;padding:3px;
  margin:12px 12px 0;background:color-mix(in srgb,var(--text) 6%,transparent);border-radius:10px}
button{display:flex;align-items:center;justify-content:center;gap:5px;height:32px;cursor:pointer;
  color:var(--text-2);font-size:13px;font-weight:600;border:none;background:transparent;
  border-radius:7px;padding:0;transition:background .15s,color .15s}
button:hover{color:var(--accent)}
button[aria-pressed=true]{color:var(--accent);background:var(--panel-bg);box-shadow:0 1px 4px #0002}
button:focus-visible{outline:2px solid var(--accent)}
i{font-size:12px}
small{font-size:10px;line-height:16px;min-width:16px;border-radius:9px;padding:0 3px;
  background:color-mix(in srgb,currentColor 10%,transparent);font-variant-numeric:tabular-nums}
</style>
