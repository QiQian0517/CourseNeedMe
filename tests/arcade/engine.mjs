import {forest,simulate} from './public/forest.mjs'
import {levels,duration,rng,wave,targets,project} from './public/levels.mjs'
export function create(id,seed){
 const level=levels[id-1],r=rng(seed+id*137),num=n=>Math.floor(r()*n),pick=a=>a[num(a.length)]
 const shuffle=a=>{for(let i=a.length-1;i>0;i--){let j=num(i+1);[a[i],a[j]]=[a[j],a[i]]}return a}
 const list=(n,f)=>Array.from({length:n},(_,i)=>f(i))
 let good=0,bad=0,actions=0,round=0,answer,s,used=new Set(),moves=0,forbidden=0,missed=0,lastShot=-200
 function next(t){
  round++
  s={start:t}
  switch(id){
   case 1: case 2: break
   case 3:{
    const zone=pick(['东','南','西','北'])
    const rows=shuffle(list(6,i=>({zone:i<3?zone:pick(['东','南','西','北'].filter(x=>x!==zone)),ready:i!==2&&i!==5,price:10+num(15)+16*((i+3)%6),code:'AX-'+(100+i*110+num(100))})))
    const prices=shuffle(rows.map(x=>x.price));rows.forEach((x,i)=>x.price=prices[i])
    answer=rows.indexOf(rows.filter(x=>x.ready&&x.zone===zone).sort((a,b)=>a.price-b.price)[0]);Object.assign(s,{zone,rows});break
   }
   case 4:{
    const w=17,h=11,cells=list(w*h,()=>1),stack=[w+1];cells[w+1]=0
    while(stack.length){
     const p=stack.at(-1),k=shuffle([1,-1,w,-w]).find(d=>{const a=p+d*2;return a>w&&a<w*(h-1)&&a%w>0&&a%w<w-1&&Math.abs(a%w-p%w)<=2&&cells[a]})
     if(k){cells[p+k]=cells[p+2*k]=0;stack.push(p+2*k)}else stack.pop()
    }
    Object.assign(s,{w,h,cells,pos:w+1,goal:w*(h-1)-2});break
   }
   case 5:s.items=shuffle([0,1,2,0,1,2]);s.boxes=shuffle([0,1,2]);break
   case 6:s.codes=shuffle(list(6,i=>100+135*i+num(130)));s.channel=num(6);s.options=shuffle(s.codes.slice());answer=s.options.indexOf(s.codes[s.channel]);break
   case 7:{
    const enemy=num(3)
    s.targets=[-5,0,5].map((base,i)=>({base,y:1.2+r()*2.4,z:11+r()*3,phase:r()*6,enemy:i===enemy}))
    break
   }
   case 8:s.seq=list(Math.min(6,3+Math.floor(good/3)),()=>num(9));s.enter=0;break
   case 9:{
    s.cubes=list(9,()=>num(4));s.cubes[num(9)]=3
    answer=s.cubes.reduce((a,b)=>a+b,0)
    const base=Math.max(1,answer-num(5));s.options=shuffle(list(5,i=>i+base));break
   }
   case 10:Object.assign(s,forest(round,t));break
  }
 }
 next(0)
 function act(a,t){
  if(t>=duration||!Number.isInteger(a.i))return null
  const i=a.i,dt=t-s.start
  let ok=false,advance=false,point=true
  switch(id){
   case 1:case 2:{
    const n=Math.floor(t/2000),key=n+'-'+i
    if(a.n!==n||used.has(key)||i<0||i>5)return null
    used.add(key);ok=wave(seed,n).find(x=>x.id===i).sun;break
   }
   case 3:case 6:ok=i===answer;advance=true;break
   case 4:{
    if(![1,-1,s.w,-s.w].includes(i))return null
    ok=!s.cells[s.pos+i];if(ok){s.pos+=i;moves++}
    advance=point=s.pos===s.goal;break
   }
   case 5:if(s.items[i]==null||!Number.isInteger(a.box))return null
    ok=s.items[i]===s.boxes[a.box];if(ok)s.items[i]=null
    advance=s.items.every(x=>x===null);break
   case 7:{
    const p=a.pose
    if(!p||t-lastShot<145||['x','z','yaw','pitch'].some((k,j)=>!Number.isFinite(p[k])||Math.abs(p[k])>[3,2,.94,200][j]))return null
    lastShot=t
    const hit=targets(s,t).find(o=>{
     const [x,y,k]=project(p,o.x,o.y,o.z)
     return Math.hypot(x-380,y-200)<=.79*k
    })
    ok=advance=!!hit?.enemy
    if(!hit)missed++
    else if(!ok)forbidden++
    break
   }
   case 8:if(dt<s.seq.length*750+600)return null
    ok=s.seq[s.enter]===i;if(ok)s.enter++
    point=s.enter===s.seq.length;advance=point||!ok;break
   case 9:ok=i===answer;advance=true;break
   case 10:{
    if(i<0||i>63||i===s.mask)return null
    for(const [j,p] of s.runners.entries()){
     const jump=4<<(3*j)
     if((i&jump)&&!(s.mask&jump)&&!p.h)p.vy=452
    }
    s.mask=i;actions++;return true
   }
  }
  actions++
  if(ok&&point)good++
  if(!ok)bad++
  if(advance)next(t)
  return ok
 }
 function view(t){
  if(id===10){
   bad+=simulate(s,t)
   if(s.runners.every(p=>p.home)){good++;next(t)}
  }
  const data={...s}
  if(id===8){const k=t-s.start-300;data.length=s.seq.length;data.lit=k>=0&&k%750<540?s.seq[Math.floor(k/750)]??-1:-1;data.ready=t-s.start>=s.seq.length*750+600;delete data.seq}
  if(id<=2)data.used=[...used].filter(x=>x.startsWith(Math.floor(t/2000)+'-')).map(x=>+x.split('-')[1])
  return {id,seed,forbidden,missed,t,round,good,bad,actions,moves,score:Math.max(0,Math.min(100,Math.round(100*good/level.goal)-bad*2)),data}
 }
 return {view,act}
}
