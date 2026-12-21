<script setup lang="ts">
import { ref } from 'vue'
import type { TabInfo } from '@shared/types'
import { store } from '../store'

const api = window.api
const brokenFavicons = ref(new Set<string>())

function tooltip(tab: TabInfo): string {
  return tab.isHome ? '新建标签页' : `${tab.title || tab.url || '未命名'}\n${tab.url}`
}

function onFaviconError(tab: TabInfo): void {
  if (tab.favicon) brokenFavicons.value.add(tab.favicon)
}

// 双击标签栏空白处新建标签页；点在标签或按钮上时不触发。
function onStripDoubleClick(event: MouseEvent): void {
  if ((event.target as HTMLElement).closest('.tab, .new-tab')) return
  api.send('tabs.create')
}
</script>

<template>
  <div class="tab-strip" @dblclick="onStripDoubleClick">
    <div
      v-for="tab in store.tabs.tabs"
      :key="tab.id"
      class="tab"
      :class="{ active: tab.id === store.tabs.activeTabId, incognito: tab.incognito }"
      :title="tooltip(tab)"
      @click="api.send('tabs.activate', tab.id)"
      @auxclick.middle.prevent="api.send('tabs.close', tab.id)"
    >
      <span class="tab-icon">
        <i v-if="tab.incognito" class="fa-solid fa-user-secret"></i>
        <i v-else-if="tab.isLoading" class="fa-solid fa-spinner spin"></i>
        <img v-else-if="tab.isHome" src="/CourseNeedMe.svg" alt="" />
        <img v-else-if="tab.favicon && !brokenFavicons.has(tab.favicon)" :src="tab.favicon" alt="" @error="onFaviconError(tab)" />
        <i v-else class="fa-solid fa-globe"></i>
      </span>
      <span class="tab-title">{{ tab.isHome ? '新建标签页' : tab.title || tab.url || '未命名' }}</span>
      <button class="tab-close" title="关闭标签页 (Ctrl+W)" @click.stop="api.send('tabs.close', tab.id)">
        <i class="fa-solid fa-xmark"></i>
      </button>
    </div>

    <button class="icon-btn new-tab" title="新建普通标签页 (Ctrl+T)" @click="api.send('tabs.create')">
      <i class="fa-solid fa-plus"></i>
    </button>
    <button class="icon-btn new-tab private-tab" title="新建无痕标签页 (Ctrl+Shift+N)" @click="api.send('tabs.private')">
      <i class="fa-solid fa-user-secret"></i>
    </button>
  </div>
</template>

<style scoped>
.incognito .tab-icon, .private-tab { color: #9671e3; }
.tab.incognito.active { box-shadow: inset 0 3px #9671e3; }
.tab-strip {
  display: flex;
  align-items: flex-end;
  gap: 2px;
  height: 38px;
  padding: 5px 8px 0;
  background: var(--chrome-bg);
  border-bottom: 1px solid var(--chrome-border);
  color: var(--chrome-fg);
  overflow-x: auto;
  scrollbar-width: none;
}

.tab-strip::-webkit-scrollbar {
  display: none;
}

.tab {
  display: flex;
  align-items: center;
  flex: 1 1 0;
  min-width: 76px;
  max-width: 240px;
  height: 100%;
  padding: 0 4px 0 10px;
  border-radius: 9px 9px 0 0;
  cursor: default;
}

.tab:hover {
  background: var(--hover);
}

.tab.active {
  background: var(--toolbar-bg);
  box-shadow: 0 1px 0 0 var(--toolbar-bg);
}

.tab-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 16px;
  height: 16px;
  margin-right: 7px;
  color: var(--text-2);
  font-size: 13px;
}

.tab-icon img {
  width: 16px;
  height: 16px;
}

.tab-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
}

/* 关闭按钮平时隐形，悬停或标签激活时出现；标签太窄时只留图标。 */
.tab-close {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 20px;
  height: 20px;
  margin-left: 4px;
  border-radius: 5px;
  color: var(--text-2);
  font-size: 11px;
  opacity: 0;
  visibility: hidden;
  transition:
    opacity 0.12s,
    background-color 0.12s;
}

.tab:hover .tab-close,
.tab.active .tab-close {
  opacity: 1;
  visibility: visible;
}

.tab-close:hover {
  background: var(--active);
  color: var(--text);
}

@media (max-width: 1100px) {
  .tab {
    min-width: 40px;
    padding-left: 0;
  }

  .tab-title,
  .tab-close {
    display: none;
  }

  .tab.active .tab-title {
    display: block;
  }

  .tab-icon {
    margin: 0 auto;
  }

  .tab.active .tab-icon {
    margin-right: 7px;
  }
}

.new-tab {
  flex: none;
  margin: 0 0 3px 6px;
  color: var(--chrome-fg);
}

.new-tab:hover {
  background: var(--active);
}
</style>
