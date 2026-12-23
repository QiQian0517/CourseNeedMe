<script setup lang="ts">
import { computed } from 'vue'
import { store } from '../store'
import { enabled, extensions, type NativeExtension } from '@shared/extensions'
import { toolbarActions } from '../toolbarExtensions'
const props = defineProps<{position: NonNullable<NativeExtension['toolbar']>['position']}>()
const buttons = computed(() => extensions.flatMap(ext => {
  const { toolbar, logo, icon }: NativeExtension = ext
  const action = toolbarActions[ext.id]
  if (!enabled(store.settings, ext.id) || !toolbar || toolbar.position !== props.position || !action) return []
  const style = logo && {
    color: logo.color, '--logo-active': logo.activeColor,
    '--logo-bg': logo.activeBackground, borderRadius: logo.radius == null ? undefined : logo.radius + 'px'
  }
  return [{ id: ext.id, toolbar, family: logo?.family ?? 'fa-solid', icon: toolbar.icon ?? icon, action, style }]
}))
</script>
<template>
  <button v-for="b in buttons" :key="b.id" :data-toolbar="b.id" class="icon-btn extension-button"
    type="button" :style="b.style" :disabled="b.action.disabled.value" :aria-label="b.toolbar.label"
    :aria-pressed="b.action.pressed.value" @click="b.action.click"
    :title="b.action.disabled.value ? b.toolbar.disabledTitle : b.action.pressed.value ? b.toolbar.activeTitle : b.toolbar.title">
    <i :class="[b.family, b.icon]" aria-hidden="true"></i>
  </button>
</template>
<style scoped>
.extension-button { margin-left: 6px; flex: none; }
.extension-button[aria-pressed="true"] { color: var(--logo-active, var(--accent)); background: var(--logo-bg, var(--accent-soft)); }
</style>
