import type { NativeImage, Rectangle } from 'electron'
type Part = {source:Rectangle; destination:Rectangle; name?:string}
export type Shot = {stamp:string; parts:Part[]; sample:Buffer; width:number;height:number}

export function crop(region:any, viewport:{width:number;height:number}): Rectangle {
  const {width:w,height:h}=viewport
  const sx=region.unit==='percent'?w/100:1, sy=region.unit==='percent'?h/100:1
  const x=Math.floor(region.x*sx), y=Math.floor(region.y*sy)
  const width=Math.min(w-x,Math.round(region.width*sx)), height=Math.min(h-y,Math.round(region.height*sy))
  if (width<1 || height<1 || x<0 || y<0) throw Error('截图区域超出视口')
  return {x,y,width,height}
}

export function sample(image:NativeImage, region?: Rectangle, viewport?: Rectangle) {
  if (region && viewport) {
    const {width,height}=image.getSize()
    const sx=width/viewport.width, sy=height/viewport.height
    image=image.crop({x:Math.floor(region.x*sx),y:Math.floor(region.y*sy),
      width:Math.max(1,Math.floor(region.width*sx)),height:Math.max(1,Math.floor(region.height*sy))})
  }
  return image.resize({width:160,height:100,quality:'good'}).toBitmap({scaleFactor:1})
}

export function delta(a:Buffer,b:Buffer,viewport:{width:number;height:number}) {
  let left=160,top=100,right=-1,bottom=-1
  if (a.length!==b.length || a.length!==64000) throw Error('截图尺寸已变化')
  for(let i=0;i<a.length;i+=4) {
    if(Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]))<12) continue
    const x=i/4%160,y=Math.floor(i/640)
    left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y)
  }
  if(right<0) return null
  const x=Math.max(0,left-2),y=Math.max(0,top-2)
  return crop({x:x/1.6,y,width:(right-x+3)/1.6,height:bottom-y+3,unit:'percent'},viewport)
}

export function mapPoint(shot:Shot,x:number,y:number) {
  const hit=shot.parts.find(({destination:d})=>x>=d.x && y>=d.y && x<d.x+d.width && y<d.y+d.height)
  if(!hit) throw Error('坐标位于图片外或拼图空隙')
  const {destination:d,source:s}=hit
  return {x:s.x+Math.floor((x-d.x)*s.width/d.width),y:s.y+Math.floor((y-d.y)*s.height/d.height)}
}

// Serialized into the isolated application renderer. No page code or network sources.
export async function compose(src:string, viewport:Rectangle, regions:(Rectangle & {name?:string})[],
  options:any, cursor:any, labels:any[]) {
  const img=new Image()
  img.src=src
  await img.decode()
  const multi=regions.length>1, cols=multi?2:1, rows=Math.ceil(regions.length/cols)
  const maxW=Math.max(...regions.map(r=>r.width)),maxH=Math.max(...regions.map(r=>r.height))
  const pad=multi?24:0
  const requested=options.scale ?? (options.mode==='native'?img.naturalWidth/viewport.width:
    Math.min(1,(options.mode==='thumbnail'?400:options.width)/(cols*maxW)))
  const scale=Math.min(requested,3200/(cols*maxW),3000/(rows*maxH))
  const w=Math.max(1,Math.round(maxW*scale)), h=Math.max(1,Math.round(maxH*scale))
  const canvas=document.createElement('canvas')
  const width=canvas.width=w*cols,height=canvas.height=(h+pad)*rows
  const ctx=canvas.getContext('2d')!
  ctx.fillStyle='#161c2c'
  ctx.fillRect(0,0,width,height)
  const parts:Part[]=[]
  const tag=(x:number,y:number,text:string)=>{
    ctx.font='bold 12px sans-serif'
    ctx.fillStyle='#5038c8'
    ctx.fillRect(x,y,ctx.measureText(text).width+8,17)
    ctx.fillStyle='white'
    ctx.fillText(text,x+4,y+13)
  }
  for(const [index,r] of regions.entries()) {
    const x=index%cols*w,y=Math.floor(index/cols)*(h+pad)+pad
    const dw=Math.max(1,Math.round(r.width*scale)),dh=Math.max(1,Math.round(r.height*scale))
    const sx=img.naturalWidth/viewport.width,sy=img.naturalHeight/viewport.height
    parts.push({source:r,destination:{x,y,width:dw,height:dh},name:r.name})
    ctx.save()
    ctx.translate(x,y)
    if(multi) tag(0,-21,(index+1)+' '+(r.name||''))
    ctx.beginPath();ctx.rect(0,0,dw,dh);ctx.clip()
    ctx.drawImage(img,r.x*sx,r.y*sy,r.width*sx,r.height*sy,0,0,dw,dh)
    if(options.grid) {
      ctx.strokeStyle='#4577ff88'
      for(let i=1;i<10;i++){
        const u=Math.round(dw*i/10),v=Math.round(dh*i/10)
        ctx.beginPath();ctx.moveTo(u,0);ctx.lineTo(u,dh);ctx.moveTo(0,v);ctx.lineTo(dw,v);ctx.stroke()
        tag(u,0,String(u+x));tag(0,v,String(v+y))
      }
    }
    for(const el of labels) {
      const b=el.rect
      if(b && el.inViewport) tag((b.x-r.x)*dw/r.width,(b.y-r.y)*dh/r.height,String(el.id))
    }
    if(cursor){
      const u=(cursor.x-r.x)*dw/r.width,v=(cursor.y-r.y)*dh/r.height
      if(u>=0 && u<dw && v>=0 && v<dh){
        ctx.beginPath();ctx.arc(u,v,6,0,Math.PI*2);ctx.fillStyle='#7549ee';ctx.fill()
        ctx.strokeStyle='#fff';ctx.stroke()
        tag(Math.max(0,Math.min(dw-180,u+8)),Math.max(0,v-20),cursor.x+','+cursor.y+' · '+cursor.xPercent+'%,'+cursor.yPercent+'%')
      }
    }
    ctx.restore()
  }
  return {width,height,parts,jpeg:canvas.toDataURL('image/jpeg',.87).split(',')[1]}
}
