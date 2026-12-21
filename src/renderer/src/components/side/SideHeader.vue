<script setup lang="ts">
defineProps<{ title: string; subtitle?: string }>()
</script>

<template>
  <header class="view-header">
    <div class="heading">
      <h2>{{ title }}</h2>
      <span v-if="subtitle" class="subtitle" :title="subtitle">{{ subtitle }}</span>
    </div>
    <div class="actions">
      <slot></slot>
    </div>
  </header>
</template>

<style scoped>
.view-header {
  flex: none;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  min-height: 50px;
  padding: 11px 12px 8px;
  background: var(--panel-head-bg);
  border-bottom: 1px solid var(--border);
}

.heading {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding-top: 2px;
}

h2 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
}

.subtitle {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-3);
  font-size: 12px;
}

.actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
}
</style>
