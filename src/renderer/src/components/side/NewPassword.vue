<script setup lang="ts">
import { reactive, ref } from 'vue'
import { store, toast, errorMessage } from '../../store'
const opened = ref(false)
const busy = ref(false)
const error = ref('')
const empty = () => ({ domains: '', username: '', password: '', description: '', confirmAny: false })
const entry = reactive(empty())
function close() {
  Object.assign(entry, empty())
  error.value = ''
  opened.value = false
}
async function save() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await window.api.invoke('password.add', { ...entry })
    close()
    toast('success', '密码已保存至本机密码箱')
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <button v-if="!opened" class="btn add-password" @click="opened = true">
    <i class="fa-solid fa-plus"></i>新增密码
  </button>
  <form v-else class="new-password" autocomplete="off" @submit.prevent="save">
    <strong>新增密码</strong>
    <small v-if="!store.settings?.passwordManagerEnabled">仅加密保存到本机，不会自动开启密码管理或授权 AI。</small>
    <label
      >域名（选填）<textarea
        v-model="entry.domains"
        maxlength="4096"
        rows="2"
        placeholder="example.com, login.example.com"
        @input="entry.confirmAny = false"
      ></textarea>
    </label>
    <small>多个域名用空格或逗号分隔，仅匹配列出的网站。留空适用于任意域名。</small>
    <label
      >用户名<input v-model="entry.username" required maxlength="512" autocomplete="off" spellcheck="false"
    /></label>
    <label
      >密码<input v-model="entry.password" required type="password" maxlength="4096" autocomplete="new-password"
    /></label>
    <label
      >描述（AI 可见）<input v-model="entry.description" maxlength="160" placeholder="例如，课程平台的学生账号"
    /></label>
    <small>描述用于帮助 AI 选择账号，勿填写账号、密码或其他敏感信息。</small>
    <label v-if="!entry.domains.trim()" class="risk">
      <input v-model="entry.confirmAny" type="checkbox" required />
      我了解任意 HTTPS 网站都可接收此密码。完全授权时，AI 可能把它填到仿冒网站，导致密码泄露。
    </label>
    <strong v-if="error" role="alert">{{ error }}</strong>
    <div>
      <button type="button" class="btn" :disabled="busy" @click="close">取消</button>
      <button
        class="btn btn-primary save-password"
        :disabled="
          busy || !entry.username.trim() || !entry.password || (!entry.domains.trim() && !entry.confirmAny)
        "
      >
        保存密码
      </button>
    </div>
  </form>
</template>
<style scoped>
.new-password,
label {
  display: grid;
  gap: 6px;
  min-width: 0;
}
.new-password {
  padding: 12px;
  gap: 10px;
  background: var(--panel-bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  font-size: 13px;
}
small,
.risk {
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-2);
}
input:not([type='checkbox']),
textarea {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  padding: 7px 9px;
  background: var(--panel-head-bg);
  color: var(--text);
  border: 1px solid var(--border-strong);
  border-radius: 5px;
  user-select: text;
  font: inherit;
  resize: vertical;
}
.risk,
[role='alert'] {
  color: var(--danger);
}
.risk {
  grid-template-columns: auto 1fr;
  align-items: start;
}
.new-password > div {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
}
</style>
