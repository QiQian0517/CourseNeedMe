<script setup lang="ts">

const draft=defineModel<RangeDraft>({default:()=>({enabled:false,start:'',end:''})})
function update(patch:Partial<RangeDraft>){
  draft.value={...draft.value,...patch}
}
</script>
<script lang="ts">
import type { SpeechRange } from '@shared/types'
export type RangeDraft={ enabled:boolean; start:string; end:string }
function parse(value:string):number{
  const parts=value.trim().replaceAll('：',':').split(':')
  if(parts.length>3||parts.some((p,i)=>!(i===parts.length-1?/^\d+(\.\d+)?$/:/^\d+$/).test(p)||(i>0&&Number(p)>=60)))
    throw Error('时间格式请用秒数、分:秒或时:分:秒')
  const result=parts.reduce((sum,p)=>sum*60+Number(p),0)
  if(result>604800)throw Error('时间超出范围')
  return result
}
export function readRange(draft?:RangeDraft):SpeechRange|undefined{
  if(!draft?.enabled)return
  const start=draft.start.trim()?parse(draft.start):0
  const end=draft.end.trim()?parse(draft.end):undefined
  if(start===0&&end==null)throw Error('请填写开始或结束时间')
  if(end!=null&&end<=start)throw Error('结束时间应晚于开始时间')
  return {start,end}
}
</script>
<template>
  <div class="speech-range">
    <label class="choose"><input type="checkbox" :checked="draft.enabled" @change="update({enabled:!draft.enabled})">仅转写片段</label>
    <template v-if="draft.enabled">
      <div class="times">
        <input aria-label="转写开始时间" placeholder="开始 00:00" :value="draft.start" @input="update({start:($event.target as HTMLInputElement).value})">
        <span>至</span>
        <input aria-label="转写结束时间" placeholder="结束 默认到结尾" :value="draft.end" @input="update({end:($event.target as HTMLInputElement).value})">
      </div>
      <p>可填秒数或 01:30。时间戳沿用原视频。</p>
    </template>
  </div>
</template>
<style scoped>
.speech-range{font-size:12px;color:var(--text-2);margin:8px 0}
.choose,.times{display:flex;align-items:center;gap:6px}
.choose{cursor:pointer;width:fit-content}
.choose input{accent-color:var(--accent);margin:0}
.times{margin-top:6px}
.times input{min-width:0;flex:1;padding:6px;border:1px solid var(--border-strong);border-radius:5px;background:var(--panel-head-bg);color:var(--text);font:inherit;user-select:text}
p{margin:5px 0;color:var(--text-2)}
</style>
