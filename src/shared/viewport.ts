export const aspectRatios = ['16:9','16:10','4:3','3:2','1:1','21:9','9:16','3:4']
export const resolutions = ['390×844','768×1024','1024×768','1280×720','1366×768','1440×900','1920×1080','2560×1440','3840×2160']
export const aiViewportModes = ['fixed', 'ratio', 'window'] as const
export type AiViewportMode = typeof aiViewportModes[number]
