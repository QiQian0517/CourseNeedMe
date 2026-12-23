import type { Component } from 'vue'
import type { ExtensionId, PanelId } from '@shared/extensions'
import LearningView from './components/side/LearningView.vue'
import VideosView from './components/side/VideosView.vue'
import DownloadsView from './components/side/DownloadsView.vue'
import TranscribeView from './components/side/TranscribeView.vue'
import ClassicSettings from './components/side/ClassicSettings.vue'
import VideoSettings from './components/side/VideoSettings.vue'

export const panels: Record<PanelId, Component> = {
  learning: LearningView, videos: VideosView, downloads: DownloadsView, transcribe: TranscribeView
}
export const settingsViews: Partial<Record<ExtensionId, Component>> = { classic: ClassicSettings, video: VideoSettings,learning:LearningView }
