<script setup lang="ts">
import { computed, ref } from 'vue'
import { permissions, risks, type Mode, type Permission } from '@shared/permissions'
const props=defineProps<{name:Permission|'all';mode:Mode;busy:boolean}>()
const emit=defineEmits<{select:[mode:Mode]}>()
const expanded=ref(false)
const info=computed(()=>props.name==='all'
  ? {label:'全部权限',risk:'security' as const,description:'人机验证不参与批量设置。问号将其余权限设为每次询问，勾选后全部允许。叉号恢复批量设置前的状态。单独调整一项会退出批量模式，其他项保持不变。'}
  : permissions[props.name])
const risk=computed(()=>risks[info.value.risk])
const labels={off:'关闭',ask:'询问',allow:'允许'}
const icons={off:'fa-xmark',ask:'fa-question',allow:'fa-check'}
const modes=computed<Mode[]>(()=>props.name==='verification'?['off','ask']:['off','ask','allow'])
const title=(mode:Mode)=>props.name==='all'?{off:'退出批量模式并恢复原设置',ask:'全部询问',allow:'全部允许'}[mode]:props.name==='verification'&&mode==='off'?'禁止':labels[mode]
const color=computed(()=>props.mode==='allow'?risk.value.color:props.mode==='ask'?'#12804e':'#697381')
</script>

<template>
  <div class="permission-row" :style="{'--selected':color}">
    <div class="setting">
      <button class="explain" :aria-expanded="expanded" :aria-controls="'permission-'+name" @click="expanded=!expanded">
        {{ info.label }}
        <i class="fa-solid fa-chevron-down" :class="{expanded}" aria-hidden="true"></i>
      </button>
      <div class="segments" role="group" :aria-label="info.label" :data-permission="name">
        <button v-for="item in modes" :key="item" :data-mode="item" :aria-label="title(item)"
          :title="title(item)" :aria-pressed="mode===item" :disabled="busy"
          @click="mode!==item && emit('select',item)"><i class="fa-solid" :class="icons[item]" aria-hidden="true"></i></button>
      </div>
    </div>
    <p v-show="expanded" :id="'permission-'+name">
      <b>{{ mode==='allow'?'已授权':mode==='ask'?'每次询问':name==='all'?'单独设置':'已关闭' }}</b>
      · {{ risk.label }} · {{ info.description }}
      <template v-if="mode==='ask'&&name!=='verification'">可仅决定本次请求，也可改为始终允许或始终不允许。</template>
    </p>
  </div>
</template>

<style scoped>
.setting,.segments,.explain{display:flex;align-items:center}
.setting{gap:8px;justify-content:space-between}
button{font:inherit;cursor:pointer;border:0;background:none;color:inherit;padding:0}
.explain{min-width:0;white-space:normal;gap:6px;text-align:left;font-weight:600;line-height:1.5;min-height:22px}
.explain i{font-size:10px;color:var(--text-2);transition:transform .18s}
.expanded{transform:rotate(180deg)}
.segments{box-sizing:border-box;height:22px;flex:none;gap:3px;background:var(--panel-bg);border:1px solid var(--border);border-radius:999px;padding:1px 2px}
.segments button{display:grid;place-items:center;width:18px;height:18px;border-radius:50%;font-size:11px;line-height:1;color:var(--text-2);transition:background .16s,color .16s}
.segments i{display:grid;place-items:center;width:100%;height:100%;line-height:1}
.segments button:hover{background:var(--border)}
.segments button[aria-pressed=true]{background:var(--selected);color:white}
button:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
p{margin:7px 0 0;line-height:1.65;font-size:12px;color:color-mix(in srgb,var(--selected),currentColor 14%)}
</style>
