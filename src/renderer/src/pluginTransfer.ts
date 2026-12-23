import { ref } from 'vue'

// Remain available when the user visits another sidebar during installation.
export const downloading = ref(false)
export const transfer = ref<{ file: string; loaded: number; total: number }>()
window.api.on('plugins.progress', (event) => {
  if (downloading.value) transfer.value = event
})
