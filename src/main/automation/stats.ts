import type { AiState } from '../../shared/types'
import { failure } from './tools'

export class Usage {
  summary:NonNullable<AiState['stats']>={calls:0,failed:0,ms:0,chars:0,images:0,imageBytes:0,pixels:0,tokens:0,started:Date.now(),manual:0,interrupted:0}
  private tools:Record<string,{calls:number;failed:number;ms:number}>=Object.create(null)
  private timeline:{name:string;ms:number;code?:string;at:number}[]=[]
  record(name:string,ms:number,result:any,err?:unknown) {
    const s=this.summary
    const t=this.tools[name]??={calls:0,failed:0,ms:0}
    t.calls++;s.calls++;t.ms+=ms;s.ms+=ms
    const code=err ? failure(err).code : result?.ok===false || result?.ready===false ? result.code??'FAILED' : undefined
    if(code){t.failed++;s.failed++}
    this.timeline.unshift({name,ms,code,at:Date.now()})
    this.timeline.length=Math.min(80,this.timeline.length)
    const data=JSON.stringify(err?failure(err):result,(key,value)=>{
      if(key==='jpeg'&&typeof value==='string'){
        s.images++;s.imageBytes+=Buffer.byteLength(value,'base64')
        return undefined
      }
      if(key==='image' && value?.width && value?.height) s.pixels+=value.width*value.height
      return value
    })??''
    s.chars+=data.length
    // Transparent, low-overhead estimate. No text or image content is stored.
    const ascii=data.replace(/[^\x00-\x7f]/g,'').length
    s.tokens+=Math.ceil(ascii/4)+data.length-ascii
  }
  report(){
    const s=this.summary
    return {...s,elapsedMs:Date.now()-s.started,averageMs:Math.round(s.ms/Math.max(1,s.calls)),
      estimate:'仅响应文字粗估，非计费值；像素统计仅含网页截图', tools:this.tools,timeline:this.timeline,
      suggestions:[...(s.images>2?['优先 page_find、mouse_probe 或局部截图']:[]),
        ...(this.tools.page_snapshot?.calls>2?['使用 page_locate 或 page_diff']:[])]}
  }
}
