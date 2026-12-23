import {paintForest} from './forest.mjs'
import {range} from './fps.mjs'
import {levels,wave,track,duration} from './levels.mjs'
import {art} from './art.mjs'
const $=q=>document.querySelector(q),main=$('main'),dlg=$('dialog'),modes=['纯视觉','结构化','混合'],pad=x=>String(x).padStart(2,'0'),tag=l=>'<span class="tag m'+modes.indexOf(l.mode)+'">'+l.mode+'</span>',btn=(s,i='',p='')=>'<button class="btn '+p+'" data-i="'+i+'">'+s+'</button>'
art($('#logo'),-1)
let sound=true,ac,playing=false,filter='',pause
function beep(ok){
 if(!sound||!ac)return
 const o=ac.createOscillator(),g=ac.createGain();o.frequency.value=ok?820:160;o.connect(g).connect(ac.destination);g.gain.value=.04;g.gain.exponentialRampToValueAtTime(.001,ac.currentTime+.13);o.start();o.stop(ac.currentTime+.14)
}
const audio=()=>$('#sound').innerHTML='<svg viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" fill="none"><path d="M3 9H7L12 5V19L7 15H3Z '+(sound?'M16 8Q20 12 16 16M19 5Q26 12 19 19':'M16 9L22 15M16 15L22 9')+'"/></svg>音效'+(sound?'开':'关')
audio();$('#sound').onclick=()=>{sound=!sound;audio();beep(true)}
async function api(url,data){
 const res=await fetch('/'+url,data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{})
 if(!res.ok)throw Error('服务连接失败')
 return res.json()
}
function modal(title,body,items){
 dlg.innerHTML='<h2>'+title+'</h2><p>'+body+'</p><div class="actions">'+items.map(([s],i)=>btn(s,i,i===items.length-1?'primary':'')).join('')+'</div>'
 dlg.querySelectorAll('button').forEach((b,i)=>b.onclick=()=>{dlg.close();items[i][1]?.()})
 dlg.oncancel=e=>{e.preventDefault();dlg.querySelector('button:last-child').blur();if(!playing)dlg.close()}
 dlg.showModal()
}
function intro(l){
 modal(pad(l.id)+'　'+l.name+'　'+tag(l),l.desc+'<br><br>限时 60 秒，目标完成 '+l.goal+' 次。按完成比例计分，每次失误扣 2 分，最高 100 分。',[['返回'],['开始挑战',()=>play(l)]])
}
async function hall(records=false){
 if(playing)return pause(records)
 $('#hall').className=records?'':'active';$('#records').className=records?'active':''
 const history=await api('history'),best={}
 for(const x of history)if((x.id!==10||x.forest)&&x.duration===duration&&x.status==='complete')best[x.id]=Math.max(best[x.id]||0,x.score)
 const total=Object.values(best).reduce((a,b)=>a+b,0)
 if(records){
 main.innerHTML='<div class="row section"><h2>成绩记录</h2>各关最佳合计 '+total+' / 1000</div><div class="list panel">'+(history.length?'<table><tr><th>日期</th><th>关卡</th><th>用时</th><th>完成</th><th>失误</th><th>操作</th><th>分数</th></tr>'+history.map(x=>'<tr>'+[new Date(x.date).toLocaleString(),pad(x.id)+' '+(x.id===10&&!x.forest?'星能工坊（旧版）':levels[x.id-1].name)+(x.duration===duration?'':'（旧版 2 分钟）'),(x.ms/1000).toFixed(1)+' 秒',x.good,x.id===7&&x.missed!=null?x.bad+'（脱靶 '+x.missed+' / 误击 '+x.forbidden+'）':x.bad,x.actions,x.status==='complete'?x.score:'中止'].map(s=>'<td>'+s+'</td>').join('')+'</tr>').join('')+'</table>':'<p>还没有成绩，去关卡大厅开始挑战吧。</p>')+'</div>';return
 }
 main.innerHTML='<section class="hero panel"><canvas width="390" height="78"></canvas><div class="eyebrow">BROWSER ARCADE</div><h1>浏览器能力挑战</h1><p>10 道关卡　/　每关 60 秒　/　满分 1000 分</p>'+btn('▶　开始闯关','','primary')+'</section><div class="section row"><h2>关卡选择<span class="sub">已完成 '+Object.keys(best).length+' / 10</span></h2><div class="filters"></div></div><div class="cards"></div><div class="hint">纯视觉 · 看图操作　　结构化 · 可读取网页元素　　混合 · 看图判断后操作控件</div>'
 art($('.hero canvas'),0);$('.hero button').onclick=()=>intro(levels.find(l=>best[l.id]==null)||levels[0])
 function render(){
 $('.filters').innerHTML=['',...modes].map(x=>'<button class="'+(x===filter?'active':'')+'">'+(x||'全部')+'</button>').join('')
 $('.filters').querySelectorAll('button').forEach((b,i)=>b.onclick=()=>{filter=modes[i-1]||'';render()})
 $('.cards').innerHTML=''
 for(const l of levels.filter(l=>!filter||l.mode===filter)){
 const b=document.createElement('button');b.className='card'
 b.innerHTML='<canvas class="picture" width="120" height="60"></canvas><span class="num">'+pad(l.id)+'</span><div class="body"><div class="row"><h3>'+l.name+'</h3>'+tag(l)+'</div><div class="meta"><span><svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2"><circle cx="10" cy="10" r="8"/><path d="M10 5V10L14 12"/></svg>01:00</span>'+(best[l.id]==null?l.skill:'最佳 '+best[l.id]+' 分')+'</div></div>'
 art(b.firstChild,l.id);b.onclick=()=>intro(l);$('.cards').append(b)
 }}
 render()
}
$('#home').onclick=$('#hall').onclick=()=>hall();$('#records').onclick=()=>hall(true);hall()
async function play(l){
 ac??=new AudioContext();ac.resume()
 const id=l.id
 playing=true
 main.innerHTML='<section class="play"><div class="row"><h2>'+pad(id)+'　'+l.name+'　'+tag(l)+'</h2><span class="feedback"></span>'+btn('Ⅱ 暂停')+'</div><div class="stats">'+['剩余','完成','失误','得分'].map(s=>'<span>'+s+' <b></b></span>').join('')+'</div><div class="arena panel">'+([3,6].includes(id)?'':'<canvas width="760" height="400"></canvas>')+'</div><div class="stage"></div><p>'+l.desc+'</p></section>'
 scrollTo(0,0)
 const arena=$('.arena'),stage=$('.stage'),canvas=$('.arena canvas'),c=canvas?.getContext('2d'),stats=document.querySelectorAll('.stats b'),feedback=$('.feedback')
 let v=await api('start',{id}),stamp=performance.now(),busy=false,ended=false,locked=false,lastRound=0,lastWave=-1,objects=[],drag=null,rotation=0,held=0,nextMove=0,flash=-1,until=0,lastPoll=0
 let fps
 const cleanup=()=>{fps?.release();ended=true;playing=false;window.onkeydown=window.onkeyup=window.onblur=window.onpagehide=null}
 window.onpagehide=()=>fetch('/abort',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({key:v.key}),keepalive:true})
 async function request(path,a={}){
 if(path==="act"&&busy){const round=v.round;while(busy)await new Promise(r=>setTimeout(r,5));if(round!==v.round||locked)return}
 if(ended||busy)return
 busy=true
 try{
 const prev=v
 v=await api(path,{key:v.key,round:v.round,...a});stamp=performance.now()
 if(v.done){
 cleanup()
 if(v.done==='complete'){
 await hall()
 modal(l.name+' · 挑战结束','<span class="score">'+v.score+'</span> / 100 分<br>完成 '+v.good+' 次，失误 '+v.bad+' 次，共 '+v.actions+' 次操作。',[['大厅'],['再来一次',()=>play(l)],id<10?['下一关',()=>intro(levels[id])]:['查看成绩',()=>hall(true)]])
 }
 return
 }
 if(id===10){
  if(prev.round!==v.round)mask=0
  v.ok=prev.bad!==v.bad?false:prev.good!==v.good?true:null
 }
 if(v.ok!==null){
 if(!v.ok||prev.round!==v.round)held=0
 if(id!==4||!v.ok||prev.good!==v.good){
 fps?.feedback(v.ok);beep(v.ok);feedback.textContent=v.ok?(id===10?'✓ 双双到家':'✓ 正确'):'失误 −2';feedback.className='feedback'+(v.ok?'':' bad');until=stamp+400
 }
 }
 }catch{cleanup();modal('连接中断','请确认本地服务仍在运行。',[['重新连接',()=>location.reload()]])}
 finally{busy=false}
 }
 const act=(i,a={})=>{if(!locked&&!v.paused)request('act',{i,...a})}
 pause=async(records=false)=>{
 if(locked||ended)return
 mask=0;fps?.release();locked=true;held=0;drag=null
 while(busy)await new Promise(r=>setTimeout(r,10))
 await request('pause');if(ended)return
 modal('已暂停','暂停期间不计时。退出会记录本次中止，不计入最佳成绩。',[['退出挑战',async()=>{await request('abort');hall(records)}],['继续游戏',async()=>{await request('resume');locked=false}]])
 }
 $('.play .btn').onclick=()=>pause()
 window.onkeydown=e=>{
 if(locked||ended)return
 if(e.key==='Escape'||(fps&&e.code==='KeyP'))return pause()
 if(fps){
  if(e.code==='Space'){e.preventDefault();if(!e.repeat)fps.shoot()}
  if(e.code.startsWith('Arrow'))e.preventDefault()
  fps.keys.add(e.code)
 }
 let k=({ArrowUp:-17,ArrowDown:17,ArrowLeft:-1,ArrowRight:1,w:-17,s:17,a:-1,d:1})[e.key]
 if(id===4&&k){e.preventDefault();if(!e.repeat){held=k;act(k);nextMove=performance.now()+190}}
 }
 window.onkeyup=e=>{held=0;fps?.keys.delete(e.code)};window.onblur=()=>{held=0;fps?.keys.clear()}
 if(id===4){
 stage.innerHTML='<div class="gridpad">'+['↑','←','↓','→'].map((x,i)=>btn(x,i)).join('')+'</div>'
 stage.querySelectorAll('button').forEach((b,i)=>{b.onpointerdown=e=>{b.setPointerCapture(e.pointerId);held=[-17,-1,17,1][i];act(held);nextMove=performance.now()+190};b.onlostpointercapture=()=>held=0})
 }
 if(id===7){
  fps=range(c,pose=>act(0,{pose}))
  stage.innerHTML=btn('锁定鼠标','','primary')+'<span>方向键瞄准 · 空格射击 · P 暂停</span>'
  stage.firstChild.onclick=async e=>{e.stopPropagation();try{await canvas.requestPointerLock()}catch{stage.lastChild.textContent='当前环境不支持锁定，请直接移动鼠标瞄准'}}
 }
 let mask=0
 if(id===10){
  const keys=['KeyA','KeyD','KeyW','ArrowLeft','ArrowRight','ArrowUp']
  const handle=e=>{
   const index=keys.indexOf(e.code)
   if(index<0||locked)return
   e.preventDefault()
   if(e.repeat)return
   mask=e.type==='keydown'?mask|(1<<index):mask&~(1<<index)
   act(mask)
  }
  const previous=window.onkeydown
  window.onkeydown=e=>{previous(e);handle(e)}
  window.onkeyup=handle
  window.onblur=()=>{mask=0;act(0)}
  stage.innerHTML='<strong>踩亮两块踏板　→　跳过红刺　→　分别进入树洞</strong>'
 }
 stage.onclick=e=>{let i=e.target.dataset.i;if(i!=null)act(+i)}
 function update(s){
 if(lastRound===v.round)return
 lastRound=v.round;rotation=0;drag=null;flash=-1
 if(id===3){
 arena.innerHTML='<div class="order">'+s.zone+'区 · 待发 · 最低运费</div><table><tr><th>航班</th><th>航区</th><th>状态</th><th>运费</th><th>操作</th></tr>'+s.rows.map((x,i)=>'<tr><td>'+x.code+'</td><td>'+x.zone+'区</td><td>'+(x.ready?'待发':'检修')+'</td><td>¥ '+x.price+'</td><td><button data-i="'+i+'">派送</button></td></tr>').join('')+'</table>'
 arena.onclick=e=>{if(e.target.dataset.i)act(+e.target.dataset.i)}
 }
 if(id===6){
 arena.innerHTML='<div class="towers"><div></div><iframe title="接收塔"></iframe></div>'
 $('.towers div').attachShadow({mode:'open'}).innerHTML='<style>:host{background:#314b75;text-align:center;font:bold 2.5cqw/2.5 monospace}</style>发射塔 · 频道表'+s.codes.map((n,i)=>'<div>CH '+(i+1)+'　 ·　 '+n+'</div>').join('')
 let f=$('iframe');f.onload=()=>{const d=f.contentDocument;d.querySelector('p').textContent='接收塔 · 请选择 CH '+(s.channel+1);d.querySelector('div').innerHTML=s.options.map((x,i)=>btn(x,i)).join('');d.onclick=e=>{if(e.target.dataset.i)act(+e.target.dataset.i)}};f.src='/tower.html'
 }
 if(id===9)stage.innerHTML=s.options.map(x=>btn(x,x,'primary')).join('')
 }
 const box=(x,y,w,h,f,r=6)=>{c.fillStyle=f;c.beginPath();c.roundRect(x,y,w,h,r);c.fill()}
 const label=(s,x,y,size=22,f='white')=>{c.fillStyle=f;c.textAlign='center';c.font='bold '+size+'px sans-serif';c.fillText(s,x,y)}
 function poly(p,f){c.beginPath();for(let [x,y] of p)c.lineTo(x,y);c.closePath();c.fillStyle=f;c.fill();c.strokeStyle='#102344';c.lineWidth=2;c.stroke()}
 function gem(i,x,y){
 if(i===0)poly([[x,y-33],[x+30,y],[x,y+33],[x-30,y]],'#ff676d')
 if(i===1)box(x-24,y-24,48,48,'#689aff')
 if(i===2)poly([[x,y-30],[x+33,y+23],[x-33,y+23]],'#50e7ab')
 box(x-9,y-7,10,10,'#ffffff99',2)
 }
 const coords=e=>{let b=canvas.getBoundingClientRect();return [(e.clientX-b.left)*760/b.width,(e.clientY-b.top)*400/b.height]}
 let n=-1
 if(canvas)canvas.onpointerdown=e=>{
 const [x,y]=coords(e)
 if(id===1){let o=objects.find(o=>Math.hypot(o.x-x,o.y-y)<33);if(o)act(o.id,{n})}
 if(id===5){
 let i=Math.floor((x-20)/120)
 if(!locked&&!drag&&e.button===0&&v.data.items[i]!=null&&Math.abs(x-80-120*i)<53&&y>45&&y<155){
  canvas.setPointerCapture(e.pointerId)
  drag={pointer:e.pointerId,i,x,y,moved:false}
 }
 }
 if(id===8&&v.data.ready)for(let i=0;i<9;i++)if(Math.abs(x-270-i%3*110)<50&&Math.abs(y-100-Math.floor(i/3)*110)<50){flash=i;act(i)}
 }
 if(id===5){
 canvas.onpointermove=e=>{
  if(drag?.pointer!==e.pointerId)return
  if(!(e.buttons&1)){drag=null;return}
  const [x,y]=coords(e)
  if(Math.hypot(x-drag.x,y-drag.y)>3)drag.moved=true
  drag.x=x;drag.y=y
 }
 canvas.onpointerup=e=>{
  if(drag?.pointer!==e.pointerId)return
  const {i,moved}=drag
  drag=null
  const [x,y]=coords(e),box=Math.floor((x-80)/200)
  if(moved&&box>=0&&box<3&&Math.abs(x-180-200*box)<96&&y>245&&y<365)act(i,{box})
 }
 canvas.onpointercancel=canvas.onlostpointercapture=e=>{if(drag?.pointer===e.pointerId)drag=null}
 window.onblur=()=>{drag=null}
 }
 if(id===9){
  canvas.style.cursor='grab'
  canvas.onpointerdown=e=>{
   if(locked||drag||e.button!==0)return
   canvas.setPointerCapture(e.pointerId)
   drag={pointer:e.pointerId,x:e.clientX,start:rotation}
   canvas.style.cursor='grabbing'
  }
  canvas.onpointermove=e=>{
   if(drag?.pointer===e.pointerId&&!locked)
    rotation=drag.start+(e.clientX-drag.x)*2*Math.PI/canvas.clientWidth
  }
  function stopRotation(){
   drag=null
   canvas.style.cursor='grab'
  }
  canvas.onpointerup=canvas.onpointercancel=canvas.onlostpointercapture=e=>{
   if(canvas.hasPointerCapture(e.pointerId))canvas.releasePointerCapture(e.pointerId)
   if(!drag||drag.pointer===e.pointerId)stopRotation()
  }
  window.onblur=stopRotation
 }
 function sprite(ctx,x,y,sun,star){
 ctx.save();ctx.translate(x,y)
 if(star){
  ctx.beginPath()
  for(let i=0;i<10;i++){
   const angle=i*Math.PI/5-Math.PI/2,r=i%2?14:30
   ctx.lineTo(r*Math.cos(angle),r*Math.sin(angle))
  }
  ctx.closePath()
  ctx.fillStyle='#ffdf34';ctx.fill()
  ctx.strokeStyle='#192440';ctx.lineWidth=3;ctx.lineJoin='round';ctx.stroke()
  ctx.restore();return
 }
 if(sun){ctx.fillStyle='#ffb421';for(let i=0;i<8;i++){ctx.rotate(Math.PI/4);ctx.fillRect(-3,23,6,7)}}
 ctx.fillStyle=sun?'#ffdf34':'#f05659';ctx.beginPath();ctx.arc(0,0,21,0,7);ctx.fill();ctx.strokeStyle='#192440';ctx.lineWidth=3;ctx.stroke()
 ctx.fillStyle='#192440'
 if(sun){ctx.fillRect(-9,-5,4,8);ctx.fillRect(5,-5,4,8);ctx.fillRect(-4,7,8,3)}
 else{ctx.fillRect(-6,-27,12,7);ctx.rotate(.785);ctx.fillRect(-12,-3,24,6);ctx.fillRect(-3,-12,6,24)}
 ctx.restore()
 }
 function draw(t,s){
 if(!c)return
 c.clearRect(0,0,760,400)
 if(id<=2){
 box(0,0,760,400,'#89dff5');for(let x of [60,300,590]){box(x,54,110,23,'#ffffff88',12);box(x+20,38,60,24,'#ffffff88',10)}
 for(let x=0;x<760;x+=10)box(x,365+Math.sin(x/62)*19,11,60,'#55c697',0)
 n=Math.floor(t/2000)
 let used=Math.floor(v.t/2000)===n?s.used:[]
 objects=wave(v.seed,n).filter(o=>!used.includes(o.id))
 if(n!==lastWave){arena.querySelectorAll('.object').forEach(el=>el.remove());lastWave=n}
 for(let o of objects){
 if(id===1)sprite(c,o.x,o.y,o.sun,o.star)
 else{
 let b=$('#o'+o.id)
 if(!b){b=document.createElement('button');b.className='object';b.id='o'+o.id;b.setAttribute('aria-label',o.sun?'太阳':o.star?'黄色五角星':'炸弹');b.innerHTML='<canvas width="64" height="64"></canvas>';sprite(b.firstChild.getContext('2d'),32,32,o.sun,o.star);const cycle=n;b.onclick=()=>act(o.id,{n:cycle});arena.append(b)}
 b.style.left=o.x/7.6+'%';b.style.top=o.y/4+'%'
 }}
 for(let i of used)$('#o'+i)?.remove()
 box(0,395,760*(1-t%2000/2000),5,'#ffe554',0)
 }
 if(id===4)s.cells.forEach((wall,i)=>{
 let x=91+i%17*34,y=13+Math.floor(i/17)*34
 box(x,y,34,34,wall?'#345c72':'#c2f1c5',0)
 if(wall)box(x+2,y+2,30,25,'#457c87',4)
 if(i===s.pos){box(x+3,y+3,28,28,'#14315c');box(x+6,y+6,22,20,'#26d89f');for(let a of [10,20])box(x+a,y+11,4,7,'#162342')}
 if(i===s.goal){box(x+6,y+4,4,27,'#162342');box(x+10,y+4,20,14,'#ffad17',1)}
 })
 if(id===5){
 s.items.forEach((a,i)=>{let x=80+120*i;box(x-53,45,106,110,drag?.i===i?'#6991a4':'#29436b');if(a!=null&&!(drag&&drag?.i===i))gem(a,x,100)})
 s.boxes.forEach((a,i)=>{let x=180+200*i;box(x-96,245,192,120,'#426589');box(x-96,245,192,12,'#80aac2');gem(a,x,308)})
 if(drag&&s.items[drag.i]!=null)gem(s.items[drag.i],drag.x,drag.y)
 }
 if(fps)fps.draw(s,t)
 if(id===8){
 label(s.ready?'请复现　'+s.enter+' / '+s.length:'请记忆　共 '+s.length+' 格',380,32)
 for(let i=0;i<9;i++)box(220+i%3*110,50+Math.floor(i/3)*110,100,100,i===s.lit?'#ffda53':i===flash&&performance.now()<until?'#76efbc':'#405788',12)
 }
 if(id===9){
 const angle=Math.PI/4-rotation,cos=Math.cos(angle),sin=Math.sin(angle)
 const depth=(x,z)=>x*sin+z*cos
 const project=(x,z)=>[380+92*(x*cos-z*sin),262+44*depth(x,z)]
 const columns=s.cubes.map((height,i)=>{
  const x=i%3-1,z=Math.floor(i/3)-1
  return {height,d:depth(x,z),base:[project(x-.5,z-.5),project(x+.5,z-.5),project(x+.5,z+.5),project(x-.5,z+.5)]}
 }).sort((a,b)=>a.d-b.d)
 for(const {base} of columns)poly(base,'#526989')
 for(const {height,base} of columns){
  let bottom=base
  for(let k=0;k<height;k++){
   const top=bottom.map(([x,y])=>[x,y-50])
   for(let i=0;i<4;i++){
    const j=(i+1)%4
    if(bottom[i][0]>bottom[j][0])poly([bottom[i],bottom[j],top[j],top[i]],bottom[i][1]>bottom[j][1]?'#377bd0':'#28b9de')
   }
   poly(top,'#9df6ff')
   bottom=top
  }
 }
 }
 if(id===10)paintForest(c,s,t,v.round,box,label,poly)
 }
 function frame(now){
 if(ended)return
 if(!locked){
 const t=Math.min(duration,v.t+Math.max(0,now-stamp)),sec=Math.ceil((duration-t)/1000)
 const values=[pad(Math.floor(sec/60))+':'+pad(sec%60),v.good+' / '+l.goal,v.bad,v.score]
 stats.forEach((b,i)=>{if(b.textContent!==String(values[i]))b.textContent=values[i]})
 stats[0].className=sec<=10?'late':''
 if(now>until)feedback.textContent=''
 update(v.data);draw(t,v.data)
 if(!busy&&held&&now>=nextMove){act(held);nextMove=now+115}
 if(!busy&&(now-lastPoll>(id===10?22:id===8?65:600)||!sec)){lastPoll=now;request('state')}
 }
 requestAnimationFrame(frame)
 }
 requestAnimationFrame(frame)
}
