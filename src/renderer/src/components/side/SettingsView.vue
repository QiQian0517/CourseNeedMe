<script setup lang="ts">
import { computed } from 'vue'
import type { SearchEngine } from '@shared/types'
import PasswordVault from './PasswordVault.vue'
import SideHeader from './SideHeader.vue'
import { store, updateSettings } from '../../store'
const settings = computed(() => store.settings)
const ENGINES: ReadonlyArray<{ id: SearchEngine; label: string }> = [
  { id: 'bing', label: '必应 Bing' },
  { id: 'baidu', label: '百度' },
  { id: 'google', label: 'Google' },
  { id: 'duckduckgo', label: 'DuckDuckGo' }
]

function setEngine(event: Event): void {
  void updateSettings({ searchEngine: (event.target as HTMLSelectElement).value as SearchEngine })
}
</script>

<template>
  <section class="settings-view scroll-y">
    <SideHeader title="设置" subtitle="地址栏与密码管理" />

    <div v-if="settings" class="content">
      <section class="group">
        <h3>地址栏</h3>
        <label class="row">
          <span class="field-label">输入文字时使用的搜索引擎</span>
          <select class="select" :value="settings.searchEngine" @change="setEngine">
            <option v-for="engine in ENGINES" :key="engine.id" :value="engine.id">{{ engine.label }}</option>
          </select>
        </label>
      </section>

      <section class="group passwords">
        <label class="password-setting">
          <strong>密码管理</strong>
          <input type="checkbox" role="switch" class="password-toggle" aria-label="密码管理"
            :checked="settings.passwordManagerEnabled"
            @change="updateSettings({ passwordManagerEnabled: ($event.target as HTMLInputElement).checked })" />
        </label>
        <p>{{ settings.passwordManagerEnabled
          ? '已开启。点击登录框，在 CourseNeedMe 面板中输入一次或选择账号。登录后确认保存，无痕页不启用。'
          : '已关闭。点击登录框可重新开启，已保存的账号会保留。' }}</p>
        <PasswordVault />
      </section>

      <p class="about"><img src="/CourseNeedMe.svg" alt="" width="28" height="28" />CourseNeedMe {{ store.appVersion }} · Electron + Vue 3 + Font Awesome</p>
    </div>
  </section>
</template>

<style scoped src="./settings.css"></style>
