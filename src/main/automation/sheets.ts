import { nativeImage, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { crop } from './screen'

// Serialized into the isolated application renderer. Input is local JPEG data only.
export async function renderSheet(images:string[],columns:number,size:number,offset=0,times?:number[]){
  const canvas=document.createElement('canvas')
  const row=Math.round(size*.7)+24
  canvas.width=columns*size
  canvas.height=Math.ceil(images.length/columns)*row
  const ctx=canvas.getContext('2d')!
  ctx.fillStyle='#141925'
  ctx.fillRect(0,0,canvas.width,canvas.height)
  ctx.font='bold 14px sans-serif'
  for(const [i,data] of images.entries()){
    const img=new Image()
    img.src='data:image/jpeg;base64,'+data
    await img.decode()
    const x=i%columns*size,y=Math.floor(i/columns)*row
    const ratio=Math.min((size-8)/img.width,(row-28)/img.height,1)
    const w=img.width*ratio,h=img.height*ratio
    ctx.drawImage(img,x+(size-w)/2,y+24+(row-24-h)/2,w,h)
    ctx.fillStyle='#303950'
    ctx.fillRect(x+2,y+2,size-4,20)
    ctx.fillStyle='#fff'
    ctx.fillText('#'+(offset+i+1)+(times?'   '+times[i].toFixed(2)+'s':''),x+10,y+17)
  }
  return {width:canvas.width,height:canvas.height,jpeg:canvas.toDataURL('image/jpeg',.84).split(',')[1]}
}

type Entry={tab:number; bytes:Buffer; width:number; height:number}
export class Sheets {
  private images=new Map<string,Entry>()
  private sheets=new Map<string,string[]>()
  private bytes=0
  private drop(id:string){
    const entry=this.images.get(id)
    if(entry) this.bytes-=entry.bytes.length
    this.images.delete(id)
  }
  clear(tab?:number){
    for(const [id,item] of this.images) if(tab===undefined||item.tab===tab)this.drop(id)
    if(tab===undefined)this.sheets.clear()
  }
  save(tab:number,id:string,jpeg:string,width:number,height:number){
    const bytes=Buffer.from(jpeg,'base64')
    const limit=48*1024*1024
    if(bytes.length>limit)throw Error('截图过大，请降低分辨率')
    while(this.images.size>=32||this.bytes+bytes.length>limit)this.drop(this.images.keys().next().value!)
    this.images.set(id,{tab,bytes,width,height})
    this.bytes+=bytes.length
  }
  private lookup(id:string){
    const item=this.images.get(id)
    if(!item)throw Error('截图不存在或缓存已失效，请重新截图')
    return item
  }
  get(a:Record<string,any>){
    const id=a.imageId??this.sheets.get(a.sheetId)?.[a.index-1]
    const {tab,bytes,width,height}=this.lookup(id)
    if(!a.region)return {tab,imageId:id,width,height,jpeg:bytes.toString('base64')}
    const region=crop(a.region,{width,height})
    const image=nativeImage.createFromBuffer(bytes).crop(region)
    return {tab,sourceImageId:id,region,...image.getSize(),jpeg:image.toJPEG(90).toString('base64')}
  }
  async make(shell:WebContents,ids:string[],size:number){
    const columns=Math.ceil(Math.sqrt(ids.length))
    const items=ids.map((imageId,i)=>{
      const {tab,width,height}=this.lookup(imageId)
      return {index:i+1,imageId,tab,width,height}
    })
    const previews=ids.map(id=>{
      const {bytes,width,height}=this.lookup(id)
      if(Math.max(width,height)<=size)return bytes.toString('base64')
      return nativeImage.createFromBuffer(bytes).resize(width>=height?{width:size}:{height:size}).toJPEG(90).toString('base64')
    })
    const result=await shell.executeJavaScriptInIsolatedWorld(4272,[{
      code:'('+renderSheet.toString()+')(...'+JSON.stringify([previews,columns,size])+')'
    }])
    for(const id of ids)this.lookup(id)
    const sheetId=randomUUID()
    if(this.sheets.size>=12)this.sheets.delete(this.sheets.keys().next().value!)
    this.sheets.set(sheetId,ids)
    return {sheetId,items,...result}
  }
}
