/** HLS 与 DASH 共用的分段模型：下载引擎只认这个结构，不关心来源。 */

export interface SegmentRef {
  seconds?: number
  url: string
  /** "start-end" 形式的字节范围 */
  range?: string
  /** AES-128 密钥地址（HLS 的 EXT-X-KEY） */
  keyUrl?: string
  keyIv?: Buffer | null
}

export interface StreamTrack {
  role: 'video' | 'audio'
  /** 直接拼接分片后得到的文件扩展名（未经 ffmpeg 转封装） */
  ext: string
  /** fMP4 的初始化段，拼接时放在最前面 */
  init: SegmentRef[]
  segments: SegmentRef[]
}

export interface StreamPlan {
  tracks: StreamTrack[]
  duration: number | null
}
