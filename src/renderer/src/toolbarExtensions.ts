import { computed, ref, type Ref } from 'vue'
import { enabled, type ExtensionId } from '@shared/extensions'
import { activeTab, store, toast, errorMessage } from './store'

const api = window.api
const tab = activeTab
const classicOrigin = computed(() => {
  const t = tab.value
  if (!t || t.incognito || t.historyPage || !/^https?:/.test(t.url)) return ''
  try { return new URL(t.url).origin } catch { return '' }
})
const compatible = computed(() => !!classicOrigin.value && enabled(store.settings, 'classic') &&
  !!store.settings?.classicSites.includes(classicOrigin.value))
const switching = ref(false)
async function toggleClassic() {
  const origin = classicOrigin.value
  if (!origin || switching.value) return
  const allow = !compatible.value
  switching.value = true
  try {
    if (!enabled(store.settings, 'classic')) store.settings = await api.invoke('extensions.set', 'classic', true)
    store.settings = await api.invoke('classic.site', origin, allow)
    toast('info', origin + (allow ? ' 已开启兼容模式' : ' 已恢复普通模式'))
  } catch (e) { toast('error', errorMessage(e)) }
  finally { switching.value = false }
}

type Toggle = { pressed: Ref<boolean>; disabled: Ref<boolean>; click: () => Promise<void> }
export const toolbarActions: Partial<Record<ExtensionId, Toggle>> = {
  classic: { pressed: compatible, disabled: computed(() => !classicOrigin.value || switching.value), click: toggleClassic }
}
