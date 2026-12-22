import { BrowserWindow, app, type WebContents, type NativeImage } from 'electron'
import { locateDecoder } from '../downloads/ffmpeg'
import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { appendFileSync, mkdtempSync, rm, rmSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { crop } from './screen'
import { renderSheet } from './sheets'

type Args=Record<string,any>
type Source={wc:WebContents; check:()=>void; rect:()=>Promise<any>;
  capture:(audioOnly:boolean)=>Promise<{viewport:any;image?:NativeImage}>}
type Frame={jpeg:Buffer;time:number;region:any}
type Job={clip?:{path:string;mime:string;startMs:number;durationMs:number};abort?:AbortController;id:string;tab:number;kind:string;duration:number;start:number;state:string;bytes:number;
  count:number;frames:Frame[];dir?:string;window?:BrowserWindow;error?:string;end?:number;
  width?:number;height?:number;stop:boolean;expires?:NodeJS.Timeout;audio:boolean}

// Runs in a private sandbox, never in a site. Only checked page pixels are sent
// to the recording canvas. Audio comes from the source WebFrameMain exclusively.
async function encode(a:any) {
  const scope=globalThis as any
  if(a.init){
    const canvas=document.createElement('canvas')
    canvas.width=a.width||2
    canvas.height=a.height||2
    const ctx=canvas.getContext('2d')!
    const stream=new MediaStream()
    if(a.audio){
      const input=await navigator.mediaDevices.getDisplayMedia({video:true,audio:true})
      const track=input.getAudioTracks()[0]
      if(!track)throw Error('无法获取标签页音频')
      stream.addTrack(track)
      input.getVideoTracks().forEach(t=>t.stop())
    }
    if(a.video)stream.addTrack(canvas.captureStream(a.fps).getVideoTracks()[0])
    const mimeType=a.video?'video/webm;codecs=vp8'+(a.audio?',opus':''):'audio/webm;codecs=opus'
    const rec=new MediaRecorder(stream,{mimeType,videoBitsPerSecond:a.bitrate*1000,audioBitsPerSecond:a.audioBitrate*1000})
    const chunks:Blob[]=[]
    rec.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)}
    scope.record={canvas,ctx,stream,rec,chunks}
    // Anchor the clip before MediaRecorder starts, not after the first JPEG and IPC.
    scope.record.startedAt = Date.now()
    rec.start(250)
  }
  const {canvas,ctx,stream,rec,chunks}=scope.record
  if(rec.state==='inactive'||stream.getTracks().some((t:MediaStreamTrack)=>t.readyState==='ended'))throw Error('录制流中断')
  if(a.jpeg){
    const image=new Image()
    image.src='data:image/jpeg;base64,'+a.jpeg
    await image.decode()
    const ratio=Math.min(canvas.width/image.width,canvas.height/image.height)
    const w=image.width*ratio,h=image.height*ratio
    ctx.fillStyle='#000'
    ctx.fillRect(0,0,canvas.width,canvas.height)
    ctx.drawImage(image,(canvas.width-w)/2,(canvas.height-h)/2,w,h)
  }
  if(a.stop){
    await new Promise<void>((resolve,reject)=>{
      rec.onstop=()=>resolve()
      rec.onerror=()=>reject(Error('录制编码失败'))
      rec.stop()
    })
    stream.getTracks().forEach((t:MediaStreamTrack)=>t.stop())
  }
  if(a.init)return {startedAt:scope.record.startedAt}
  if(!chunks.length)return ''
  const blob=new Blob(chunks.splice(0))
  return new Promise<string>((resolve,reject)=>{
    const reader=new FileReader()
    reader.onload=()=>resolve(String(reader.result).split(',')[1])
    reader.onerror=()=>reject(Error('读取编码数据失败'))
    reader.readAsDataURL(blob)
  })
}

export class Recordings {
  private jobs=new Map<string,Job>()
  private alive(j:Job){
    if(this.jobs.get(j.id)!==j||j.state!=='recording')throw Error('录制已停止')
  }
  private destroy(j:Job){
    if(j.window&&!j.window.isDestroyed()){
      j.window.webContents.session.setDisplayMediaRequestHandler(null)
      j.window.destroy()
    }
    j.window=undefined
  }
  private erase(j:Job){
    j.abort?.abort()
    this.destroy(j)
    if(j.dir){
      // Windows may retain the HTTP stream handle until the next event-loop turn.
      const dir=j.dir
      try{rmSync(dir,{recursive:true,force:true})}
      catch{rm(dir,{recursive:true,force:true,maxRetries:8,retryDelay:150},err=>{
        if(err)console.warn('录制缓存清理失败',err.code)
      })}
    }
    j.dir=undefined
    j.frames=[]
  }
  clear(tab?:number,id?:string){
    let cleared=0
    for(const j of this.jobs.values()){
      if((tab!==undefined&&j.tab!==tab)||(id&&j.id!==id))continue
      this.jobs.delete(j.id)
      clearTimeout(j.expires)
      this.erase(j)
      cleared++
    }
    return {cleared}
  }
  interrupt(){
    for(const j of this.jobs.values())if(j.state==='recording')this.fail(j,'用户接管，录制已取消')
  }
  private fail(j:Job,error:string){
    j.error=/^[\u4e00-\u9fff，。 ]+$/.test(error)?error:'录制中断，请检查当前标签页及采集范围'
    j.state='failed'
    j.end=Date.now()
    this.erase(j)
  }
  private async send(j:Job,args:Args,maxBytes:number){
    this.alive(j)
    const code='('+encode.toString()+')('+JSON.stringify(args)+')'
    const data=await j.window!.webContents.executeJavaScript(code,true)
    this.alive(j)
    if(args.init){
      if(!Number.isFinite(data?.startedAt))throw Error('无法确定录制起点')
      j.start=data.startedAt
      return
    }
    if(!data)return
    const chunk=Buffer.from(data,'base64')
    if(j.bytes+chunk.length>maxBytes)throw Error('录制超出大小限制，请缩短时长或降低码率')
    appendFileSync(join(j.dir!,'record.webm'),chunk)
    j.bytes+=chunk.length
  }
  async start(kind:string,a:Args,src:Source){
    if([...this.jobs.values()].some(j=>j.state==='recording'))throw Error('已有录制任务，请等待完成或提前停止')
    if(this.jobs.size>=6)throw Error('请先清理旧录制任务')
    const id=randomUUID()
    const j:Job={id,kind,tab:a.tab,duration:a.duration,start:Date.now(),state:'recording',
      bytes:0,count:0,frames:[],stop:false,audio:kind==='screen_audio'||!!a.audio}
    this.jobs.set(id,j)
    j.expires=setTimeout(()=>this.clear(j.tab,id),15*60*1000)
    try {
      if(kind!=='screen_frames'){
        const dir=j.dir=mkdtempSync(join(app.getPath('temp'),'cnm-record-'))
        const file=join(dir,'encoder.html')
        writeFileSync(file,'<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:">')
        const win=j.window=new BrowserWindow({show:false,skipTaskbar:true,webPreferences:{
          partition:'cnm-private-encoder',backgroundThrottling:false,nodeIntegration:false,contextIsolation:true,sandbox:true}})
        const wc=win.webContents
        let used=false
        wc.session.setDisplayMediaRequestHandler((req,cb)=>{
          try{
            src.check()
            if(used||!j.audio||req.frame!==wc.mainFrame||!req.audioRequested||this.jobs.get(id)!==j)return cb(null)
            used=true
            const frame=src.wc.mainFrame
            cb({video:frame,audio:frame,enableLocalEcho:true})
          }catch{cb(null)}
        })
        await win.loadFile(file)
        this.alive(j)
      }
      await this.tick(j,a,src,true)
      this.alive(j)
      void this.loop(j,a,src).catch(e=>{if(j.state==='recording'&&this.jobs.has(id))this.fail(j,String(e.message))})
      return this.summary(j)
    }catch(e){this.clear(j.tab,id);throw e}
  }
  private async tick(j:Job,a:Args,src:Source,init=false){
    this.alive(j)
    src.check()
    const audio=j.kind==='screen_audio'
    const rect=audio?undefined:await src.rect()
    const {image,viewport}=await src.capture(audio)
    src.check()
    this.alive(j)
    let jpeg:Buffer|undefined,region
    if(image){
      region=crop(rect??{x:0,y:0,...viewport},viewport)
      const {width,height}=image.getSize()
      const x=Math.floor(region.x*width/viewport.width),y=Math.floor(region.y*height/viewport.height)
      let piece=image.crop({x,y,width:Math.min(width-x,Math.max(1,Math.round(region.width*width/viewport.width))),
        height:Math.min(height-y,Math.max(1,Math.round(region.height*height/viewport.height)))})
      const size=piece.getSize()
      if(init){
        const ratio=Math.min((a.width??(a.height?3840:1920))/size.width,(a.height??(a.width?2160:1080))/size.height,a.width||a.height?Infinity:1)
        j.width=a.width??Math.min(3840,Math.max(2,2*Math.round(size.width*ratio/2)))
        j.height=a.height??Math.min(2160,Math.max(2,2*Math.round(size.height*ratio/2)))
      }
      if(size.width>j.width!||size.height>j.height!)piece=piece.resize(size.width/j.width!>size.height/j.height!?{width:j.width}:{height:j.height})
      jpeg=piece.toJPEG(90)
    }
    if(init)j.start=Date.now()
    if(j.kind==='screen_frames'){
      if(j.bytes+jpeg!.length>a.maxBytes)throw Error('截帧超出大小上限')
      j.frames.push({jpeg:jpeg!,region,time:(Date.now()-j.start)/1000})
      j.bytes+=jpeg!.length
    }else{
      await this.send(j,{init,video:!audio,audio:j.audio,fps:a.fps,width:j.width,height:j.height,
        bitrate:a.bitrate??1600,audioBitrate:a.audioBitrate,jpeg:jpeg?.toString('base64')},a.maxBytes)
    }
    j.count++
  }
  private async loop(j:Job,a:Args,src:Source){
    const interval=j.kind==='screen_frames'?a.interval*1000:j.kind==='screen_audio'?150:1000/a.fps
    let next=interval
    const duration=j.duration*1000
    while(true){
      this.alive(j)
      src.check()
      const elapsed=Date.now()-j.start
      if(j.stop||elapsed>=duration)break
      if(elapsed<next){await delay(Math.min(75,next-elapsed,duration-elapsed));continue}
      await this.tick(j,a,src)
      next=Math.max(next+interval,Date.now()-j.start)
    }
    if(j.window)await this.send(j,{stop:true},a.maxBytes)
    this.alive(j)
    src.check()
    if(!j.bytes)throw Error('没有录到有效内容')
    this.destroy(j)
    j.end=Date.now()
    j.state='ready'
  }
  private summary(j:Job){
    const elapsed=( (j.end??Date.now())-j.start)/1000
    return {id:j.id,tab:j.tab,kind:j.kind,state:j.state,elapsed,duration:j.duration,
      progress:j.state==='ready'?1:Math.min(.999,elapsed/j.duration),error:j.error,bytes:j.bytes,
      width:j.width,height:j.height,audio:j.audio,frames:j.kind==='screen_audio'?undefined:j.count}
  }
  async excerpt(tab:number,id:string,startMs:number,endMs:number,configured:string){
    const j=this.jobs.get(id)
    if(!j||!j.dir||j.tab!==tab||j.state!=='ready')throw Error('录制尚未完成')
    const bin=locateDecoder(configured)
    if(!bin)throw Error('解码器不可用')
    const audio=j.kind==='screen_audio'
    const input=join(j.dir,'record.webm'),output=join(j.dir,audio?'excerpt.m4a':'excerpt.mp4')
    startMs=Math.max(0,Math.floor(startMs))
    const durationMs=Math.min((j.end??Date.now())-j.start,Math.ceil(endMs))-startMs
    if(!Number.isFinite(durationMs)||durationMs<1)throw Error('无可用片段')
    const controller=j.abort=new AbortController()
    const args=['-nostdin','-hide_banner','-loglevel','error','-protocol_whitelist','file,pipe','-i',input,
      '-ss',String(startMs/1000),'-t',String(durationMs/1000),
      ...(audio?['-vn']:['-map','0:v:0','-c:v','mpeg4','-q:v','4','-pix_fmt','yuv420p']),
      ...(j.audio?['-map','0:a:0','-c:a','aac','-b:a','96k']:['-an']),'-movflags','+faststart',output]
    j.state='processing'
    await new Promise<void>((ok,fail)=>execFile(bin.path,args,{windowsHide:true,timeout:30000,signal:controller.signal},
      error=>error?fail(Error('片段处理失败')):ok()))
    if(!this.jobs.has(id))throw Error('录制已失效')
    j.bytes=statSync(output).size
    if(!j.bytes||j.bytes>104857600)throw Error('片段大小异常')
    rmSync(input,{force:true})
    j.clip={path:output,mime:audio?'audio/mp4':'video/mp4',startMs,durationMs}
    j.state='ready'
    return {startMs,durationMs}
  }
  file(id:string){
    const j=this.jobs.get(id)
    if(!j?.dir||j.state!=='ready')return
    if(j.clip)return {...j.clip,bytes:j.bytes}
    return {path:join(j.dir,'record.webm'),bytes:j.bytes,mime:j.kind==='screen_audio'?'audio/webm':'video/webm'}
  }
  async read(name:string,a:Args,base:string,shell:WebContents){
    const j=this.jobs.get(a.id)
    if(!j||j.tab!==a.tab)throw Error('未找到当前标签页录制任务')
    if(name==='record_stop')j.stop=true
    const info=this.summary(j)
    if(name!=='record_result'||j.state!=='ready')return info
    const file=this.file(j.id)
    if(file)return {...info,...file,url:base+'/api/v1/clips/'+j.id}
    const offset=a.index!==undefined?a.index-1:a.offset
    const selected=j.frames.slice(offset,offset+(a.index?1:a.limit))
    if(!selected.length)throw Error('帧编号超出范围')
    const items=selected.map(({time,region},i)=>({index:offset+i+1,time,region}))
    if(a.index)return {...info,items,jpeg:selected[0].jpeg.toString('base64')}
    const images=selected.map(f=>f.jpeg.toString('base64'))
    const result=await shell.executeJavaScriptInIsolatedWorld(4272,[{
      code:'('+renderSheet.toString()+')(...'+JSON.stringify([images,Math.ceil(Math.sqrt(images.length)),a.tileWidth,offset,items.map(i=>i.time)])+')'
    }])
    if(!this.jobs.has(j.id))throw Error('录制已失效')
    return {...info,items,overview:{width:result.width,height:result.height},jpeg:result.jpeg}
  }
}
