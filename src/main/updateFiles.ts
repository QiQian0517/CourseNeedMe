import {createHash} from 'node:crypto'
import {open} from 'node:fs/promises'

export function packageFor(tag:string,platform:string,arch:string,portable:boolean) {
  const suffix = platform==='win32' && arch==='x64' ? 'win-x64.'+(portable?'zip':'exe')
    : platform==='linux' && arch==='x64' ? 'linux-x86_64.AppImage'
    : platform==='darwin' && ['arm64','x64'].includes(arch) ? 'mac-'+arch+'.dmg' : null
  if(!suffix || !/^v\d+\.\d+\.\d+$/.test(tag))throw Error('暂不支持当前系统或版本')
  return 'CourseNeedMe-'+tag.slice(1)+'-'+suffix
}

export async function verifiedDownload(res:Response,path:string,size:number,digest:string,progress:(n:number)=>void) {
  if(!res.ok||!res.body||!Number.isSafeInteger(size)||size<=0||size>1024**3||!/^sha256:[a-f0-9]{64}$/.test(digest))
    throw Error('下载失败或缺少校验信息')
  const file=await open(path,'wx',0o600)
  try {
    const reader=res.body.getReader()
    const hash=createHash('sha256')
    let n=0
    while(true){
      const {done,value}=await reader.read()
      if(done)break
      n+=value.byteLength
      if(n>size)throw Error('安装包大小异常')
      hash.update(value)
      await file.writeFile(value)
      progress(n)
    }
    if(n!==size||'sha256:'+hash.digest('hex')!==digest)throw Error('安装包校验失败，已停止更新')
    await file.sync()
  } finally {await file.close()}
}

// The downloaded archive is expanded alongside the old installation before exit.
// Keep the original folder as a backup, including any user-added files.
export const portableSwap = `
$ErrorActionPreference='Stop'
$old=$env:CNM_OLD
$next=$env:CNM_NEXT
$backup=$next+'.previous'
$exe='CourseNeedMe.exe'
try {
  Wait-Process -Id ([int]$env:CNM_PID) -Timeout 90 -ErrorAction SilentlyContinue
  if(Get-Process -Id ([int]$env:CNM_PID) -ErrorAction SilentlyContinue){throw 'Application still running'}
  if(!(Test-Path -LiteralPath (Join-Path $next $exe))){throw 'Incomplete update'}
  for($i=0;$i -lt 25;$i++){
    try{[IO.Directory]::Move($old,$backup);break}catch{if($i -eq 24){throw};Start-Sleep -Milliseconds 400}
  }
  try {
    [IO.Directory]::Move($next,$old)
    Start-Process -FilePath (Join-Path $old $exe) -WorkingDirectory $old
  } catch {
    if([IO.Directory]::Exists($old)){[IO.Directory]::Move($old,$next)}
    [IO.Directory]::Move($backup,$old)
    throw
  }
} catch {
  Add-Type -AssemblyName System.Windows.Forms
  [void][System.Windows.Forms.MessageBox]::Show($_.Exception.Message,'CourseNeedMe update failed')
}
`
