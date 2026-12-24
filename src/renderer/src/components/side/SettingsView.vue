<script setup lang="ts">
import { computed } from 'vue'
import { aspectRatios, resolutions, type AiViewportMode } from '@shared/viewport'
import type { SearchEngine } from '@shared/types'
import AppFooter from '../AppFooter.vue'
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

function installUpdate() { void window.api.invoke('app.installUpdate') }
function viewRelease() { void window.api.invoke('shell.openExternal', 'https://github.com/QiQian0517/CourseNeedMe/releases/latest') }
function setEngine(event: Event): void {
  void updateSettings({ searchEngine: (event.target as HTMLSelectElement).value as SearchEngine })
}
</script>

<template>
  <section class="settings-view scroll-y">
    <SideHeader title="设置" subtitle="地址栏、AI 显示与密码管理" />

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

      <section class="group">
        <h3>AI 打开的屏幕默认比例</h3>
        <label class="row">
          <span class="field-label">显示方式</span>
          <select class="select" aria-label="AI 默认显示方式" :value="settings.aiViewportMode"
            @change="updateSettings({ aiViewportMode: ($event.target as HTMLSelectElement).value as AiViewportMode })">
            <option value="fixed">固定分辨率</option>
            <option value="ratio">固定比例</option>
            <option value="window">不固定（跟随窗口）</option>
          </select>
        </label>
        <label v-if="settings.aiViewportMode === 'fixed'" class="row">
          <span class="field-label">分辨率</span>
          <select class="select" aria-label="AI 默认分辨率" :value="settings.aiResolution"
            @change="updateSettings({ aiResolution: ($event.target as HTMLSelectElement).value })">
            <option v-for="size in resolutions" :key="size" :value="size">{{ size }}</option>
          </select>
        </label>
        <label v-else-if="settings.aiViewportMode === 'ratio'" class="row">
          <span class="field-label">宽高比</span>
          <select class="select" aria-label="AI 默认宽高比" :value="settings.aiAspectRatio"
            @change="updateSettings({ aiAspectRatio: ($event.target as HTMLSelectElement).value })">
            <option v-for="ratio in aspectRatios" :key="ratio" :value="ratio">{{ ratio }}</option>
          </select>
        </label>
        <p class="tip">仅用于 AI 新开的标签页。当前页面可在地址栏右侧的「⋯」中单独调整。</p>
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

      <section class="group passwords">
        <label class="password-setting">
          <strong>开发者选项</strong>
          <input type="checkbox" role="switch" class="password-toggle" aria-label="开发者选项"
            :checked="settings.developerMode"
            @click.prevent="updateSettings({ developerMode: !settings.developerMode })" />
        </label>
        <p><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> 实验性功能可能不稳定或存在风险。开启后可在右侧栏查看开发者选项。</p>
      </section>

      <section class="group">
        <h3>应用更新</h3>
        <div class="row">
          <button class="text-btn" @click="installUpdate">一键更新</button>
          <button class="text-btn" @click="viewRelease">在 GitHub 查看</button>
        </div>
        <p class="tip">下载并校验后自动退出、更新和重启。请先保存工作。记忆、插件和设置将保留。</p>
      </section>
      <AppFooter class="about" in-shell />
    </div>
  </section>
</template>

<style scoped src="./settings.css"></style>
