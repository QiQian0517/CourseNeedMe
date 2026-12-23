<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'
import { extensionSettings,errorMessage } from '../../store'
import SideHeader from './SideHeader.vue'
defineEmits(['back'])
type Item=Record<string,any>
const request=(name:string,args:Item={})=>window.api.invoke('fast_response.request',name,args)
const active=ref<Item>(),runs=ref<Item[]>([]),templates=ref<Item[]>([])
const definition=ref(''),notice=ref(''),issue=ref('')
let timer:ReturnType<typeof setInterval>,generation=-1
async function refresh(){
  try{
    const state=await request('active')
    active.value=state.active
    if(generation!==state.generation){
      runs.value=await request('runs')
      generation=state.generation
    }
  }catch(e){issue.value=errorMessage(e)}
}
async function choose(template:string){
  try{
    const result=await request('workflow_help',{template})
    definition.value=JSON.stringify(result.definition,null,2)
    notice.value=''
    issue.value=''
  }catch(e){issue.value=errorMessage(e)}
}
async function check(){
  notice.value=''
  issue.value=''
  try{
    const p=await request('validate',{definition:JSON.parse(definition.value)})
    notice.value=p.count+' 步 · '+(p.writes?'会操作网页':'只读')+' · 超时 '+p.timeoutMs+' ms'+(p.missing.length?' · 缺少 '+p.missing.join('、'):'')
  }catch(e){issue.value=errorMessage(e)}
}
async function stop(){
  try{await request('cancel',{runId:active.value?.runId});await refresh()}catch(e){issue.value=errorMessage(e)}
}
onMounted(()=>{
  request('workflow_help').then(v=>templates.value=v.templates).catch(e=>issue.value=errorMessage(e))
  void refresh()
  timer=setInterval(refresh,1200)
})
onUnmounted(()=>clearInterval(timer))
</script>
<template>
  <section class="fast scroll-y">
    <SideHeader title="快速响应" subtitle="本机监听事件 · 条件命中后立即执行">
      <button v-if="extensionSettings==='fast_response'" @click="$emit('back')">返回拓展</button>
      <button v-else @click="refresh">刷新</button>
    </SideHeader>
    <div class="body">
      <div v-if="active" class="task">{{ active.state }} · {{ active.step }} · {{ active.hits }} 次命中
        <button @click="stop">停止</button></div>
      <h3>响应模板</h3>
      <p>选择模板查看和预检。AI 可通过 fast_response 直接执行，无需保存为技能。</p>
      <details v-for="t in templates" :key="t.id">
        <summary>{{ t.title }}</summary>
        <p>{{ t.when }}</p><button @click="choose(t.id)">载入模板</button>
      </details>
      <textarea v-model="definition" rows="8" placeholder="粘贴响应定义 JSON 或从上方载入" @input="notice='';issue=''" />
      <button :disabled="!definition.trim()" @click="check">只读预检 · 不执行</button>
      <p v-if="notice">{{ notice }}</p><p v-if="issue" role="alert">{{ issue }}</p>
      <h3>运行记录</h3>
      <p v-if="!runs.length">暂无运行记录</p>
      <details v-for="r in runs" :key="r.runId">
        <summary>{{ r.title || '临时响应' }} · {{ r.state }} · {{ r.ms }} ms</summary>
        <pre>{{ JSON.stringify(r,null,2) }}</pre>
      </details>
    </div>
  </section>
</template>
<style scoped>
.fast{height:100%;overflow:auto}
.body{padding:0 14px 20px;font-size:13px;line-height:1.6}
h3{font-size:14px;margin:16px 0 6px}
details{padding:8px 0;border-bottom:1px solid var(--border)}
summary,button{cursor:pointer}
button,textarea{background:var(--panel-bg);border:1px solid var(--border);padding:6px 10px;color:inherit;border-radius:8px}
textarea{display:block;width:100%;margin:12px 0 8px;resize:vertical;box-sizing:border-box}
p{color:var(--text-2)}
pre{white-space:pre-wrap;overflow-wrap:anywhere}
[role=alert]{color:#ce3546}
.task{display:flex;align-items:center;justify-content:space-between}
</style>
