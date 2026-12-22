import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import type { WebContents,NativeImage } from 'electron'
import { compose,crop,delta,mapPoint,sample,type Shot } from './screen'
import { pending } from './network'

type Args = Record<string,any>
type Read = (name:string,args:Args)=>Promise<any>
type Capture = ()=>Promise<{image:NativeImage; viewport:any}>
type State = {text:string;controls:Args[];stamp:Args;cursor?:string}
export class Memory {
  traces=new Map<string,{stamp:string;points:{x:number;y:number}[]}>()
  shots=new Map<string,Shot>()
  states=new Map<string,State>()
  put<T>(map:Map<string,T>,value:T,limit=6) {
    if(map.size>=limit) map.delete(map.keys().next().value!)
    const id=randomUUID(); map.set(id,value); return id
  }
}

function minus(lines:string[],previous:string[]) {
  const left=new Map<string,number>()
  for(const line of previous) left.set(line,(left.get(line)??0)+1)
  const output:string[]=[]
  for(const line of lines){
    const n=left.get(line)??0
    if(n) left.set(line,n-1)
    else if(line) output.push(line.slice(0,300))
    if(output.length===24) break
  }
  return output
}
export function diff(before:State,after:State){
  const lines=(s:State)=>s.text.split(/\r?\n/).map(v=>v.trim())
  const a=lines(before),b=lines(after)
  const changed=after.controls.filter((v,i)=>JSON.stringify(v)!==JSON.stringify(before.controls[i])).slice(0,25)
  return {addedText:minus(b,a),removedText:minus(a,b),changed,
    removedControls:before.controls.slice(after.controls.length,after.controls.length+25),
    viewportChanged:JSON.stringify(before.stamp)!==JSON.stringify(after.stamp)}
}

export class Observer {
  constructor(private memory:Memory,private wc:WebContents,private shell:WebContents,private read:Read,
    private capture:Capture, private check:()=>void,private cursor:(width:number,height:number)=>any,
    private save:(id:string,jpeg:string,width:number,height:number)=>void){}
  async state(textOnly=false,point?:Args):Promise<State> {
    return this.read('inspect',{textOnly,x:point?.x,y:point?.y})
  }
  async checkpoint(id?:string) {
    const previous=id?this.memory.states.get(id):undefined
    if(id&&!previous) throw Error('检查点已失效')
    const now=await this.state()
    const checkpoint=this.memory.put(this.memory.states,now)
    if(!previous)return {checkpoint}
    const unchanged=JSON.stringify(previous)===JSON.stringify(now)
    return {checkpoint,unchanged,...diff(previous,now)}
  }
  async compare(a:Args) {
    const from=this.memory.states.get(a.from)
    if(a.from&&!from) throw Error('基线已失效，请重新建立')
    const now=await this.state(a.mode==='text')
    return {stateId:this.memory.put(this.memory.states,now),...(from?diff(from,now):{baseline:true})}
  }
  async locate(filters:Args){
    return (await this.read('page_snapshot',{...filters,inspectOnly:true,compact:true})).elements
  }
  async assert(expect:Args) {
    const text=(await this.state(true)).text
    const missing=(expect.contains??[]).filter((q:string)=>!text.includes(q))
    const unexpected=(expect.notContains??[]).filter((q:string)=>text.includes(q))
    const count=expect.element ? (await this.locate(expect.element)).length : undefined
    const ok=!missing.length&&!unexpected.length&&(count===undefined || (expect.count===undefined ? count>0 : count===expect.count))
    return {ok,missing,unexpected,count}
  }
  async pixels(region?:Args) {
    const {image,viewport}=await this.capture()
    return sample(image,region?crop(region,viewport):undefined,viewport)
  }
  async waitFor(a:Args,startImage?:Buffer) {
    const start=Date.now()
    let stable=start, last=startImage
    const until=a.until??'dom'
    if ((until==='text'||until==='text_gone')&&!a.text) throw Error('请提供等待的文字')
    while(true) {
      this.check()
      const loading=this.wc.isLoadingMainFrame()
      const requests=pending(this.wc.session,this.wc.id)
      let ready=!loading
      if (until==='network_idle') {
        if(loading||requests) stable=Date.now()
        ready=Date.now()-stable>=a.stableMs
      } else if (until==='text'||until==='text_gone') {
        ready=(await this.state(true)).text.includes(a.text)===(until==='text')
      } else if (until==='element'||until==='element_gone') {
        ready=((await this.locate(a)).length>0)===(until==='element')
      } else if (until==='visual_stable'||until==='changed'){
        const next=await this.pixels(a.region)
        const different=last && !!delta(last,next,{width:160,height:100})
        if(!last||different) stable=Date.now()
        last=next
        ready=until==='changed'?!!different:Date.now()-stable>=a.stableMs
      }
      const elapsedMs=Date.now()-start
      if(ready||elapsedMs>=a.timeoutMs) return {ready,until,loading,pendingRequests:requests,elapsedMs,
        stableMs:Date.now()-stable,code:ready?undefined:'TIMEOUT'}
      await wait(120)
    }
  }
  async baseline(a:Args) {
    return {state:a.diff?await this.state():undefined,image:a.wait==='changed'?await this.pixels():undefined}
  }
  async map(a:Args) {
    const shot=this.memory.shots.get(a.imageId)
    if(!shot || shot.stamp!==JSON.stringify(await this.read('stamp',{}))) throw Error('截图已失效，请重新截图')
    if(a.unit==='percent') throw Error('截图坐标请使用像素')
    if(a.points)return {...a,points:a.points.map(([x,y]:number[])=>{
      const p=mapPoint(shot,x,y)
      return [p.x,p.y]
    })}
    const start=mapPoint(shot,a.x,a.y)
    const end=a.toX===undefined?null:mapPoint(shot,a.toX,a.toY)
    return {...a,...start,...(end?{toX:end.x,toY:end.y}:{})}
  }
  async screenshot(a:Args) {
    const stamp=JSON.stringify(await this.read('stamp',{}))
    const {image,viewport}=await this.capture()
    const {width,height}=viewport
    const cursor=this.cursor(width,height)
    const bitmap=sample(image)
    let list:Args[]=[{x:0,y:0,width,height}]
    if(a.mode==='diff'||a.from) {
      const prev=this.memory.shots.get(a.from)
      if (!prev || prev.stamp!==stamp) throw Error('截图基线已失效')
      const area=delta(prev.sample,bitmap,viewport)
      if(!area) return {changed:false,viewport,imageId:a.from}
      list=[area]
    } else if(a.regions) list=a.regions
    else if(a.region) list=[a.region]
    else if(a.centerCursor||a.mode==='cursor'){
      if(!cursor) throw Error('当前鼠标不可用')
      const r=a.radius
      list=[{x:Math.max(0,cursor.x-r),y:Math.max(0,cursor.y-r),width:r*2,height:r*2}]
    } else if(a.element!==undefined) list=[await this.read('element_rect',a)]
    const regions=list.map(r=>({...crop(r,viewport),name:r.name}))
    const snap=a.numbers?await this.read('page_snapshot',{}):null
    const args=[image.toDataURL(),viewport,regions,a,a.cursor?cursor:null,snap?.elements??[]]
    const result=await this.shell.executeJavaScriptInIsolatedWorld(4272,[{
      code:'('+compose.toString()+')(...'+JSON.stringify(args)+')'
    }])
    this.check()
    if(stamp!==JSON.stringify(await this.read('stamp',{}))) throw Error('截图期间视口变化')
    const {parts,jpeg}=result
    const imageId=this.memory.put(this.memory.shots,{stamp,sample:bitmap,parts,width:result.width,height:result.height},32)
    this.save(imageId,jpeg,result.width,result.height)
    return {imageId,viewport,parts,image:{width:result.width,height:result.height},...(a.captureOnly?{cached:true}:{jpeg}),
      cursor:a.cursor?cursor:undefined,snapshot:snap?.snapshot,changed:a.from?true:undefined}
  }
}
