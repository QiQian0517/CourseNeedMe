<script setup lang="ts">
import { version } from '../../../../package.json'

const props = defineProps<{ inShell?: boolean }>()
const repository = 'https://github.com/QiQian0517/CourseNeedMe'

function openProject(event: MouseEvent): void {
  if (!props.inShell) return
  event.preventDefault()
  window.api.send('tabs.create', repository)
}
</script>

<template>
  <footer class="app-footer">
    <span>CourseNeedMe</span>
    <span class="version">v{{ version }}</span>
    <a :href="repository" target="_blank" rel="noopener noreferrer" title="在 GitHub 查看 CourseNeedMe"
      aria-label="在 GitHub 查看 CourseNeedMe" @click="openProject">
      <i class="fa-brands fa-github" aria-hidden="true"></i>
    </a>
  </footer>
</template>

<style scoped>
.app-footer {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--text-2);
  font-size: 13px;
  font-weight: 500;
}
.version {
  font-size: 12px;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}
a {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  color: inherit;
  font-size: 17px;
  text-decoration: none;
  transition: color 150ms, background-color 150ms;
}
a:hover, a:focus-visible {
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 10%, transparent);
}
</style>
