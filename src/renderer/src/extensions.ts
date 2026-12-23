import { defineComponent,h,type Component } from 'vue'
import type { ExtensionId, PanelId } from '@shared/extensions'
import LearningView from './components/side/LearningView.vue'
import FastResponseView from './components/side/FastResponseView.vue'
const libraryPanel=(plugin:'memory'|'skill')=>defineComponent({
  name:plugin==='memory'?'MemoryView':'SkillView',
  setup:()=>()=>h(LearningView,{plugin})
})
const memory=libraryPanel('memory'),skill=libraryPanel('skill')
import VideosView from './components/side/VideosView.vue'
import DownloadsView from './components/side/DownloadsView.vue'
import TranscribeView from './components/side/TranscribeView.vue'
import ClassicSettings from './components/side/ClassicSettings.vue'
import VideoSettings from './components/side/VideoSettings.vue'

export const panels: Record<PanelId, Component> = {
  memory, skill, fast_response:FastResponseView, videos: VideosView, downloads: DownloadsView, transcribe: TranscribeView
}
export const settingsViews: Partial<Record<ExtensionId, Component>> = { classic: ClassicSettings, video: VideoSettings }
