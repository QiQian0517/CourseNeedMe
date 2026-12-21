<script setup lang="ts">
import { ref } from 'vue'
import type { EventApi } from '@shared/types'
import { toast } from '../store'

const props = defineProps<{ offer: NonNullable<EventApi['password-offer']> }>()
const busy = ref(false)
const dismiss = () => window.api.invoke('password.dismiss', props.offer.id)
async function confirm(): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    await window.api.invoke('password.confirm', props.offer.id)
    toast('success', '已加密保存，下次点击登录框可选择账号')
  } catch {
    toast('error', '未能保存，请核对登录页面和系统安全存储')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <form class="login-offer" role="dialog" aria-labelledby="offer-title" autocomplete="off"
    @submit.prevent="confirm" @keydown.esc.prevent="dismiss">
    <header>
      <i class="fa-solid fa-key"></i>
      <strong id="offer-title">{{ offer.saved ? '更新已保存的密码？' : '保存此网站的密码？' }}</strong>
      <button class="icon-btn" type="button" title="关闭" @click="dismiss"><i class="fa-solid fa-xmark"></i></button>
    </header>
    <b>{{ offer.origin }}</b>
    <p><bdi>{{ offer.username }}</bdi> · ••••••••</p>
    <p>确认登录成功后，在本机加密保存。</p>
    <footer>
      <button type="button" class="btn decline" :disabled="busy" @click="dismiss">暂不保存</button>
      <button class="btn btn-primary" :disabled="busy">{{ offer.saved ? '更新' : '保存' }}</button>
    </footer>
  </form>
</template>

<style scoped>
.login-offer { position: absolute; z-index: 5; top: 6px; right: 8px; width: min(356px, calc(100% - 16px)); padding: 16px; background: var(--card-bg); border: 1px solid var(--border); border-radius: 12px; box-shadow: var(--shadow); max-height: calc(100% - 12px); overflow: auto; }
header, footer { display: flex; gap: 10px; align-items: center; }
header > i { color: var(--accent); }
strong { flex: 1; font-size: 15px; }
b { display: block; margin: 10px 0; overflow-wrap: anywhere; }
p { color: var(--text-2); font-size: 12px; line-height: 1.6; margin: 8px 0; }
footer { margin-top: 14px; justify-content: flex-end; }
</style>
