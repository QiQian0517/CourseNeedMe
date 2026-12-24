export const permissions = {
  loginPages: {group:'密码和登录',icon:'key',label:'允许 AI 操作登录和密码相关页面',risk:'security',
    description:'允许 AI 读取和操作包含密码或验证码输入框的登录页面，包括页面内容、DOM、截图、录制和页面交互。设为「询问」时每个页面首次操作需确认一次，仅当前页面本次打开有效，刷新、跳转或重新打开后需重新确认。密码箱、自行输入密码和登录快捷方式仍分别受其他权限控制。'},
  vault: {group:'密码和登录',icon:'key',label:'允许 AI 输入已保存密码并执行登录操作',risk:'security',
    description:'允许 AI 使用与网站匹配的已保存账号登录。网站能读取填入的密码，未限定域名的密码也可能被填入仿冒网站。'},
  passwordInput:{group:'密码和登录',icon:'key',label:'允许 AI 输入自行提供或对话中得知的密码并执行登录操作',risk:'security',
    description:'允许 AI 在 HTTPS 同源登录表单输入自行提供或从对话中得知的密码并执行登录操作。不会保存密码，网站可读取输入内容。'},
  login:{group:'密码和登录',icon:'key',label:'允许 AI 使用邮箱、手机号、社交媒体等方式执行登录操作',risk:'security',
    description:'AI 可使用已有登录状态或网页提供的账号快捷登录。需要密码或验证码时请配合完成验证。密码输入另行授权。此项通过提示词约束 AI，不会强制拦截网页操作。'},
  uploads: {group:'本地文件',icon:'folder-open',label:'允许 AI 上传本地文件',risk:'security',
    description:'允许 AI 浏览可选目录、查看文件名和路径，并向网站提交文件。网站可能立即上传，撤销无法收回已提交的文件。'},
  history: {group:'浏览记录',icon:'clock-rotate-left',label:'允许 AI 查看浏览记录',risk:'privacy',
    description:'允许 AI 搜索和打开普通浏览记录，包括标题、网址及访问时间。这些信息可能泄露个人偏好，AI 无法删除记录。'},
  location:{group:'网站和隐私',icon:'globe',label:'允许 AI 授权网站获取位置',risk:'privacy',
    description:'允许 AI 同意网站获取精确或大致位置。定位仍受操作系统设置限制。'},
  siteData:{group:'网站和隐私',icon:'globe',label:'允许 AI 授权网站存储和通知',risk:'privacy',
    description:'允许 AI 同意通知、持久存储和第三方 Cookie 访问请求，网站可能跨页面关联你的活动。'},
  camera:{group:'设备和网络',icon:'video',label:'允许 AI 授权摄像头',risk:'privacy',
    description:'允许 AI 同意网站使用摄像头录制画面。系统授权仍需本人完成。'},
  microphone:{group:'设备和网络',icon:'microphone',label:'允许 AI 授权麦克风',risk:'privacy',
    description:'允许 AI 同意网站使用麦克风录音。系统授权仍需本人完成。'},
  hardware:{group:'设备和网络',icon:'microphone',label:'允许 AI 授权外设和传感器',risk:'security',
    description:'允许 AI 同意网站访问 USB、串口、MIDI、HID、传感器等设备。网站可能控制设备，系统设备选择仍需本人操作。'},
  network:{group:'设备和网络',icon:'microphone',label:'允许 AI 授权本机和局域网访问',risk:'security',
    description:'允许 AI 同意网站连接本机服务或局域网设备，网站可能读取或更改内部数据。'},
  clipboard:{group:'系统和应用',icon:'desktop',label:'允许 AI 使用系统剪贴板',risk:'privacy',
    description:'允许 AI 复制、剪切、粘贴和同意网站读取剪贴板，可能暴露敏感内容或覆盖已有内容。'},
  filesystem:{group:'系统和应用',icon:'desktop',label:'允许 AI 授权网站读写文件',risk:'security',
    description:'允许 AI 同意网站提出的文件系统权限请求。网站可能修改文件，系统选择器和文件上传仍单独控制。'},
  external:{group:'系统和应用',icon:'desktop',label:'允许 AI 打开外部应用',risk:'security',
    description:'允许 AI 确认打开外部协议链接，可能把链接内容交给其他应用并触发操作。'},
  menu:{group:'系统和应用',icon:'desktop',label:'允许 AI 使用右键菜单和打印',risk:'privacy',
    description:'允许 AI 通过菜单打开链接、下载内容或唤起系统打印。剪贴板另行授权。开发者工具和系统确认仍由用户操作。'},
  extensions: {group:'拓展和模型',icon:'puzzle-piece',label:'允许 AI 开启和下载拓展',risk:'safe',
    description:'允许 AI 开启内置拓展，下载和切换转写模型。下载会占用流量和磁盘空间，不包括外部工具和插件。'}
} as const
export type Permission = keyof typeof permissions
export type Mode = 'off'|'ask'|'allow'
export const modeOrder: readonly Mode[] = ['off','ask','allow']
export type Modes = Record<Permission,Mode> & Record<string,Mode>
export const risks = {
  security:{label:'存在安全风险',color:'#ce3546'},
  privacy:{label:'存在隐私风险',color:'#8244cb'},
  safe:{label:'常规权限',color:'#2468cc'}
}
export type Risk = keyof typeof risks
export interface PermissionInfo {
  label: string
  description: string
  risk: Risk
  group?: string
  icon?: string
  modes?: readonly Mode[]
}
export const permissionKeys=Object.keys(permissions) as Permission[]

export const bulkKeys=permissionKeys

export function permissionModes(info:PermissionInfo):Mode[]{
  const allowed=info.modes ?? modeOrder
  return modeOrder.filter(mode=>allowed.includes(mode))
}
export const groupKeys=permissionKeys.filter((key,i)=>permissionKeys.findIndex(k=>permissions[k].group===permissions[key].group)===i)
export const siteKeys:Record<string,Permission>={
  geolocation:'location','geolocation-approximate':'location',
  notifications:'siteData','persistent-storage':'siteData','storage-access':'siteData','top-level-storage-access':'siteData',
  'idle-detection':'siteData','local-fonts':'siteData','window-management':'siteData','system-wake-lock':'siteData',
  'speaker-selection':'hardware',midi:'hardware',midiSysex:'hardware',usb:'hardware',hid:'hardware',
  serial:'hardware',nfc:'hardware','smart-card':'hardware',sensors:'hardware',vr:'hardware','hand-tracking':'hardware',
  'local-network':'network','local-network-access':'network','loopback-network':'network',
  'clipboard-read':'clipboard','clipboard-sanitized-write':'clipboard',fileSystem:'filesystem'
}

export function mediaPermissions(types?:string[]):Permission[]{
  if(types?.length && types.every(t=>t==='audio'))return ['microphone']
  if(types?.length && types.every(t=>t==='video'))return ['camera']
  return ['camera','microphone']
}
