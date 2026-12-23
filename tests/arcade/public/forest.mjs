export function forest(round,t){
 const layouts=[
  [[155,520,345],[155,520,345]],
  [[335,460,175,590],[165,485,318,598]],
  [[385,505,218,610],[305,435,165,565]],
  [[165,415,306,573],[385,505,230,605]]
 ]
 return {clock:t,mask:0,runners:layouts[(round-1)%4].map(([plate,gate,...spikes],i)=>({
  plate,gate,spikes,reverse:round%2===0&&i===1,x:50,h:0,vy:0,open:false,home:false,flash:0
 }))}
}
export function simulate(s,t){
 let faults=0
 while(s.clock<t){
  const dt=Math.min(8,t-s.clock)/1000
  s.clock+=dt*1000
  for(const [i,p] of s.runners.entries()){
   if(p.home)continue
   const keys=s.mask>>(3*i)
   const dx=((keys&2?1:0)-(keys&1))*(p.reverse?-1:1)
   const limit=s.runners[1-i].open?705:p.gate-25
   p.x=Math.max(22,Math.min(limit,p.x+dx*210*dt))
   p.vy-=1320*dt
   p.h=Math.max(0,p.h+p.vy*dt)
   if(!p.h)p.vy=0
   if(p.h<15&&p.spikes.some(x=>Math.abs(x-p.x)<32)){
    p.x=p.open?p.plate:50;p.h=p.vy=0;p.flash=s.clock+420;faults++;continue
   }
   if(p.h===0&&Math.abs(p.x-p.plate)<33)p.open=true
   if(p.x>=684&&p.h<8)p.home=true
  }
 }
 return faults
}
export function paintForest(c,s,t,round,box,label,poly){
 const colors=['#ffbf50','#70edff'],ink='#112e3b'
 const sky=c.createLinearGradient(0,0,0,400)
 sky.addColorStop(0,'#185965');sky.addColorStop(1,'#123c45')
 box(0,0,760,400,sky,0)
 for(let j=0;j<18;j++){
  let x=j*47-18
  box(x,0,14+j%4*6,400,j%2?'#154753':'#12444a',0)
  for(let y of [4,204]){
   box(x-14,y,55,22+j%4*8,'#116056',12)
   box(x+4,y,3,40+j%5*11,'#408568')
  }
 }
 for(let j=0;j<55;j++)box(j*97%760,j*133%400+5*Math.sin(t/600+j),3,3,'#fffb9988')
 for(const [i,p] of s.runners.entries()){
  const y=177+i*196,f=colors[i],other=colors[1-i],X=x=>p.reverse?760-x:x
  box(0,y,760,27,'#503c37',0);box(0,y,760,8,'#4cac61',0);box(0,y,760,3,'#a3ed76',0)
  for(let j=0;j<38;j++)box(j*20,y+8,9,4+j%4*2,'#347452',0)
  const door=X(705)
  box(door-30,y-76,60,76,f,27);box(door-23,y-69,46,69,ink,21)
  label(p.home?'✓':'⌂',door,y-28,26,f)
  for(let x of p.spikes)for(let j=-1;j<=1;j++){
   const a=X(x)+j*16
   poly([[a-9,y],[a,y-21],[a+9,y]],'#ff6976')
  }
  const a=X(p.plate),b=X(p.gate),open=s.runners[1-i].open
  box(a-33,y-6,66,8,ink,2);box(a-28,y-(p.open?4:11),56,p.open?4:10,other,3)
  label(p.open?'✓ 已踩下':'踩这里 ↓',a,y-25,15,other)
  if(!open){
   box(b-13,y-109,26,109,ink)
   for(let k=0;k<6;k++)box(b-10,y-105+k*17,20,13,f,2)
   label('等队友',b,y-117,14,f)
  }else box(b-14,y-4,28,4,f)
  if(!p.home){
   const x=X(p.x),z=y-p.h
   const step=p.h?3:(s.mask>>(i*3)&3)?Math.sin(t/60)*3:0
   for(let k of [-1,1])box(x+7*k-4,z-9+k*step,8,9,f,3)
   box(x-17,z-37,34,32,ink,12);box(x-14,z-34,28,27,p.flash>t?'#ff6877':f,10)
   for(let k of [-1,1]){
    box(x+6*k-2,z-25,4,8,ink,2)
    box(x+(k<0?-12:0),z-44,12,10,i?'#d9faff':'#a7ef70',5)
   }
  }
  box(14,y-164,210,30,ink)
  label(i?'蓝芽   ←  →  移动   ↑ 跳':'金芽   A  D  移动   W 跳',119,y-143,16,f)
  label(p.home?'已到家':p.flash>t?'小心尖刺！':!p.open?'先踩发光踏板':!open?'切换到队友踩踏板':p.reverse?'◀ 进入树洞':'进入树洞 ▶',458,y-143,16,'#fff7c4')
 }
 label('林区 '+round,690,35,16,'white')
}
