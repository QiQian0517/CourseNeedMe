<script setup lang="ts">
import SideHeader from './SideHeader.vue'
import { store, updateSettings } from '../../store'

const durations = [0, 5, 10, 20] as const
function changeTrail(event: Event) {
  const value = Number((event.target as HTMLSelectElement).value)
  const pointerTrail = durations.find(seconds => seconds === value)
  if (pointerTrail !== undefined) void updateSettings({ pointerTrail })
}
</script>

<template>
  <section class="settings-view scroll-y">
    <SideHeader title="开发者选项" subtitle="实验性功能可能不稳定或存在风险" />
    <div class="content">
      <section class="group">
        <h3>AI 鼠标</h3>
        <label class="row">
          <span class="field-label">AI 鼠标轨迹显示</span>
          <select class="select" aria-label="AI 鼠标轨迹显示" :value="store.settings?.pointerTrail" @change="changeTrail">
            <option v-for="seconds in durations" :key="seconds" :value="seconds">
              {{ seconds ? seconds + ' 秒' : '关闭' }}
            </option>
          </select>
        </label>
        <p class="tip">显示最近一段时间的移动路径。轨迹仅在本机显示，暂停或停止 AI 时清空。</p>
      </section>
      <section class="group">
        <h3>AI 权限</h3>
        <label class="password-setting">
          <span class="field-label">自动同意询问</span>
          <input type="checkbox" role="switch" class="password-toggle" aria-label="自动同意询问"
            :checked="store.settings?.autoApproveAsk"
            @change="updateSettings({ autoApproveAsk: ($event.target as HTMLInputElement).checked })" />
        </label>
        <p class="tip">每当 AI 触发权限询问时，自动同意一次。仅本次请求有效，不会更改权限管理中的「询问 / 允许」设置；关闭开发者选项后不生效。</p>
      </section>
    </div>
  </section>
</template>

<style scoped src="./settings.css"></style>
<style scoped>
.curve-setting { margin-top: 14px; }
</style>
