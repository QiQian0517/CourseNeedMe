import {project,targets} from './levels.mjs'
export function range(c,fire){
 const p={yaw:0,pitch:0,x:0,z:0},keys=new Set(),el=c.canvas
 let last=0,shot=-500,result='',hitAt=-500
 const clamp=(v,m)=>Math.max(-m,Math.min(m,v))
 function aim(x,y){
  p.yaw=clamp(p.yaw+x*.0018,.94)
  p.pitch=clamp(p.pitch-y*.88,200)
 }
 function shoot(){
  const now=performance.now()
  if(now-shot<160)return
  shot=now;fire({...p})
 }
 el.style.cursor='none'
 el.onmousemove=e=>{if(document.pointerLockElement===el)aim(e.movementX,e.movementY)}
 function point(e){
  const b=el.getBoundingClientRect()
  p.yaw=((e.clientX-b.left)/b.width-.5)*1.88
  p.pitch=(.5-(e.clientY-b.top)/b.height)*400
 }
 el.onpointermove=e=>{if(!document.pointerLockElement)point(e)}
 el.onpointerdown=e=>{if(e.button===0){if(!document.pointerLockElement&&e.pointerType!=="mouse")point(e);shoot()}}
 function draw(s,t){
  const dt=Math.min(.05,(t-last)/1000);last=t
  const axis=(a,b)=>Number(keys.has(a))-Number(keys.has(b))
  const walk=axis('KeyW','KeyS')*dt*4,side=axis('KeyD','KeyA')*dt*4
  p.x=clamp(p.x+side*Math.cos(p.yaw)+walk*Math.sin(p.yaw),3)
  p.z=clamp(p.z+walk*Math.cos(p.yaw)-side*Math.sin(p.yaw),2)
  aim(axis('ArrowRight','ArrowLeft')*dt*475,axis('ArrowDown','ArrowUp')*dt*250)
  function rect(x,y,w,h,f){c.fillStyle=f;c.fillRect(x,y,w,h)}
  function line(x,y,u,v,f,w=2){c.beginPath();c.moveTo(x,y);c.lineTo(u,v);c.strokeStyle=f;c.lineWidth=w;c.stroke()}
  function world(a,b,f){const [x,y]=project(p,...a),[u,v]=project(p,...b);line(x,y,u,v,f,1)}
  const horizon=200+p.pitch
  rect(0,0,760,400,'#8bdff0');rect(0,horizon,760,400,'#344a64')
  for(let x=-60;x<60;x+=2){
   const [a,b]=project(p,x,6,17),[u,v]=project(p,x+2,6,17)
   if(u<a||a>760||u<0)continue
   const [,d]=project(p,x,0,17),[,e]=project(p,x+2,0,17)
   c.fillStyle=x%4?'#4a6487':'#536f90';c.beginPath();c.moveTo(a,b);c.lineTo(u,v);c.lineTo(u,e);c.lineTo(a,d);c.fill()
   world([x,5.7,17],[x+2,5.7,17],'#ffcc55')
  }
  for(let i=-48;i<=48;i+=2)world([i,0,-4],[i,0,17],'#63829b')
  for(let i=-2;i<18;i+=2)world([-50,0,i],[50,0,i],'#63829b')
  let hint
  for(let o of targets(s,t)){
   const [x,y,k]=project(p,o.x,o.y,o.z),r=k*.79
   if(o.enemy&&(x<0||x>760||y<0||y>400))hint=[x,y]
   const [,bottom]=project(p,o.x,0,o.z)
   line(x,y,x,bottom,'#192940',k*.12)
   for(let [size,color] of [[1,'#11213e'],[.93,o.enemy?'#ff503f':'#14ceae'],[.7,'white'],[.51,o.enemy?'#ff503f':'#14ceae']]){
    c.beginPath();c.arc(x,y,r*size,0,7);c.fillStyle=color;c.fill()
   }
   if(!o.enemy)for(let i of [-1,1])line(x-r*.3,y+i*r*.3,x+r*.3,y-i*r*.3,'white',5)
  }
  if(hint){
   c.fillStyle='#ffdc56';c.font='bold 24px sans-serif';c.textAlign='center'
   c.fillText(hint[0]<0?'◀':hint[0]>760?'▶':hint[1]<0?'▲':'▼',Math.max(20,Math.min(740,hint[0])),Math.max(28,Math.min(380,hint[1])))
  }
  const now=performance.now(),kick=Math.max(0,1-(now-shot)/125)*18
  rect(432,310-kick,67,92,'#111d34');rect(440,317-kick,51,67,'#48779a');rect(448,320-kick,35,44,'#233752')
  rect(455,300-kick,20,14,'#162342');rect(461,302-kick,8,6,'#77efce')
  rect(444,365-kick,72,64,'#162342');rect(454,374-kick,51,9,'#ffbf42')
  if(kick>10)rect(458,266,14,28,'#ffdf61')
  for(let i of [-1,1])for(let [f,w] of [['#142641',5],['white',2]]){
   line(380+i*5,200,380+i*15,200,f,w);line(380,200+i*5,380,200+i*15,f,w)
  }
  if(now-hitAt<380){c.font='bold 17px sans-serif';c.textAlign='center';c.fillStyle='white';c.fillText(result,380,160)}
 }
 return {draw,keys,shoot,feedback(ok){hitAt=performance.now();result=ok?'命中':'失误'},release(){keys.clear();if(document.pointerLockElement===el)document.exitPointerLock()}}
}
