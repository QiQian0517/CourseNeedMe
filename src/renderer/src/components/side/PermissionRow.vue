<script setup lang="ts">
import { computed, ref } from 'vue'
import { permissionModes, permissions, risks, type Mode, type Permission, type PermissionInfo } from '@shared/permissions'
const props=defineProps<{name:string;mode:Mode;busy:boolean;info?:PermissionInfo;allowAutoApprove?:boolean}>()
const emit=defineEmits<{select:[mode:Mode]}>()
const expanded=ref(false)
const info=computed<PermissionInfo>(()=>props.name==='all'
  ? {label:'全部权限',risk:'security',description:'全部权限覆盖内置权限和插件注册的权限。勾选后全部允许；问号将全部设为每次询问；叉号全部关闭。单独调整一项会退出总开关，其他项保持不变。'}
  : props.info ?? permissions[props.name as Permission])
const risk=computed(()=>risks[info.value.risk])
const labels={off:'关闭',ask:'询问',allow:'允许'}
const icons={off:'fa-xmark',ask:'fa-question',allow:'fa-check'}
const baseModes=computed<Mode[]>(()=>permissionModes(info.value))
const modes=computed<Mode[]>(()=>
  props.allowAutoApprove && !baseModes.value.includes('allow') ? [...baseModes.value,'allow'] : baseModes.value)
const allowAlways=computed(()=>baseModes.value.includes('allow'))
const title=(mode:Mode)=>props.name==='all'?{off:'全部关闭',ask:'全部询问',allow:'全部允许'}[mode]:mode==='off'&&!allowAlways.value?'禁止':labels[mode]
const color=computed(()=>props.mode==='allow'?risk.value.color:props.mode==='ask'?'#12804e':'#697381')
const summary=computed(()=>props.mode==='allow'
  ? props.allowAutoApprove && !allowAlways.value ? '已允许' : '已授权'
  : props.mode==='ask' ? '每次询问' : props.name==='all' ? '单独设置' : '已关闭')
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
          @click="(name==='all'||mode!==item)&&emit('select',item)"><i class="fa-solid" :class="icons[item]" aria-hidden="true"></i></button>
      </div>
    </div>
    <p v-show="expanded" :id="'permission-'+name">
      <b>{{ summary }}</b>
      · {{ risk.label }} · {{ info.description }}
      <template v-if="allowAutoApprove">「允许」：AI 仍需逐次申请，由插件自动确认本次请求；「询问」：每次手动确认。</template>
      <template v-if="mode==='ask'&&name!=='all'&&allowAlways">可仅决定本次请求，也可改为始终允许或始终不允许。</template>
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
