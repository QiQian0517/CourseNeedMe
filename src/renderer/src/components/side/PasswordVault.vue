<script setup lang="ts">
import { onUnmounted, ref } from 'vue'
import { toast } from '../../store'
import NewPassword from './NewPassword.vue'

const items = ref<Array<{ id: number; origin: string; username: string; description: string }>>([])
const removing = ref<number | null>(null)
const pending = ref(false)
const loading = ref(true)
const error = ref(false)
let revision = 0

async function refresh() {
  const request = ++revision
  try {
    const saved = await window.api.invoke('password.list')
    if (request !== revision) return
    items.value = saved
    error.value = false
    if (!saved.some(item => item.id === removing.value)) removing.value = null
  } catch {
    if (request === revision) error.value = true
  } finally {
    if (request === revision) loading.value = false
  }
}
async function forget(id: number) {
  if (pending.value || id !== removing.value) return
  pending.value = true
  try {
    await window.api.invoke('password.remove', id)
    removing.value = null
    await refresh()
    toast('success', '已从本机密码箱删除')
  } catch {
    toast('error', '删除失败，请重试')
  } finally {
    pending.value = false
  }
}
onUnmounted(window.api.on('password-changed', refresh))
void refresh()
</script>

<template>
  <div class="vault-manager">
    <NewPassword />
    <div class="heading">
      <strong>已保存的密码<span v-if="!loading && !error">（{{ items.length }}）</span></strong>
      <button type="button" class="icon-btn" title="刷新密码列表" aria-label="刷新密码列表" @click="refresh">
        <i class="fa-solid fa-rotate-right"></i>
      </button>
    </div>
    <p v-if="loading">正在读取本机密码箱…</p>
    <p v-else-if="error" role="alert">读取失败，请检查系统安全存储后刷新。</p>
    <p v-else-if="!items.length">尚未保存密码。新增后将加密保存在本机，重启后仍可用。</p>
    <div v-else class="vault-entries">
      <section v-for="item in items" :key="item.id" class="vault-entry">
        <div class="row">
          <div class="identity">
            <strong><bdi>{{ item.username }}</bdi></strong>
            <p>{{ item.origin }}</p>
          </div>
          <button v-if="removing !== item.id" type="button" class="btn btn-danger remove-login"
            :disabled="pending" @click="removing = item.id">删除</button>
        </div>
        <p v-if="item.description" class="description">描述 · {{ item.description }}</p>
        <template v-if="removing === item.id">
          <p>从本机删除这条密码？该条目下的所有域名都将失去此密码。</p>
          <div class="row confirm">
            <button type="button" class="btn cancel-forget" :disabled="pending" @click="removing = null">取消</button>
            <button type="button" class="btn btn-danger forget" :disabled="pending" @click="forget(item.id)">确认删除</button>
          </div>
        </template>
      </section>
    </div>
  </div>
</template>

<style scoped>
.vault-manager {display:grid;grid-template-columns:minmax(0,1fr);gap:8px;margin:4px 0;font-size:13px}
.row,.heading {display:flex;align-items:center;justify-content:space-between;gap:8px}
.heading .icon-btn {color:var(--text-2)}
.identity {min-width:0;overflow-wrap:anywhere}
.vault-entries {max-height:275px;overflow:auto;border:1px solid var(--border);border-radius:8px}
.vault-entry {padding:10px;background:var(--panel-head-bg)}
.vault-entry+.vault-entry {border-top:1px solid var(--border)}
.vault-entry button {flex:none}
p {margin:2px 0 0;font-size:12px;line-height:1.55;color:var(--text-2);overflow-wrap:anywhere}
.description {white-space:pre-wrap}
.confirm {justify-content:flex-end;margin-top:6px}
</style>
