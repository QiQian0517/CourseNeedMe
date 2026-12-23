import {rng} from './levels.mjs'
const ink='#162342'
export function art(canvas,id){
 const c=canvas.getContext('2d'),r=rng(1234+id),w=canvas.width,h=canvas.height
 const rect=(x,y,a,b,f)=>{c.fillStyle=f;c.fillRect(Math.floor(x),Math.floor(y),a,b)}
 function disk(x,y,d,f){for(let j=-d;j<=d;j++){let a=Math.round(Math.sqrt(d*d-j*j));rect(x-a,y+j,a*2+1,1,f)}}
 function cloud(x,y){for(let [a,b,d] of [[0,0,37],[5,-3,27],[10,-6,15],[13,-8,9]])rect(x+a,y+b,d,4,'#fffdf1')}
 function island(x,y,d){
 for(let j=0;j<d*1.6;j+=3){let k=Math.floor((1-Math.abs(j/d-.8))*d*.62+r()*5);rect(x+j,y,3,k,ink);rect(x+j,y,3,k-3,r()<.5?'#684964':'#995665');rect(x+j,y,3,k*.45|0,'#cb775b')}
 rect(x-2,y-2,d*1.6+4,6,ink);rect(x-1,y-2,d*1.6+2,5,'#27876a');rect(x-1,y-3,d*1.6+2,3,'#94df4d')
 for(let j=0;j<d;j++)rect(x+r()*d*1.6,y-3+r()*5,2,1,r()<.5?'#fffb94':'#3cb454')
 }
 function pine(x,y,d){rect(x-1,y-5,3,5,ink);for(let i=0;i<d;i++){rect(x-i,y-2*d+i*2,2*i+1,3,'#154956');rect(x-i,y-2*d+i*2,i,2,'#1c9976')}}
 if(id===-1){['  #    #  ','   ####   ','  #mmmm#  ',' #mmmmmm# ','#mm#mm#mm#','#mmmmmmmm#','#m######m#',' # #  # # '].forEach((s,y)=>[...s].forEach((v,x)=>v!=' '&&rect(2*x+2,2*y+2,2,2,v=='#'?ink:'#36dba4')));return}
 const colors=['#68d5fa','#66c8ff','#ff907a','#302967','#52ba94','#392065','#fa8eac','#188892','#282562','#6484e6','#fc9148']
 let g=c.createLinearGradient(0,0,0,h);g.addColorStop(0,colors[id]);g.addColorStop(1,['#c0f6ec','#ffe997','#938bee','#cf92ed','#b0ed87','#f28aca','#ffe6a2','#64dfbe','#956bef','#97e7fe','#ffe085'][id]);rect(0,0,w,h,g)
 if(id===0){
 disk(323,23,15,'#ffeda0');disk(323,23,12,'#ffda56')
 for(let [x,y] of [[138,20],[182,35],[254,16],[296,42],[345,25],[370,38]])cloud(x,y)
 for(let j=0;j<2;j++)for(let i=135;i<w;i+=2){let y=54+Math.sin(i*.08+j*2)*5+Math.sin(i*.19)*2+j*6;rect(i,y,2,22,j?'#40b5ab':'#75d7bb')}
 rect(0,62,w,22,'#38bce6');for(let j=0;j<130;j++)rect(r()*w,62+r()*17,2+(r()*10|0),1,'#a8fcf5')
 island(181,48,23);pine(201,45,6);pine(208,45,4)
 island(235,47,63);for(let x of [244,251,259,304,311,322])pine(x,44,5+(r()*6|0))
 for(let i=0;i<4;i++)rect(262+3*i,45,3,34,['#197cc5','#4ce4fa','#fff','#77f6ff'][i])
 for(let i=0;i<4;i++){rect(276+i,39-i*5,20-i*2,5,ink);rect(278+i,39-i*5,16-i*2,5,i%2?'#ef5247':'#fff6d6')}
 rect(278,14,16,11,ink);rect(280,16,12,6,'#ffd448');rect(285,16,2,6,ink);rect(276,23,20,2,ink);rect(285,4,2,10,ink);rect(287,4,10,4,'#ef5247')
 for(let i=0;i<5;i++)rect(284-i*2,9+i,4+i*4,2,'#d43f3e')
 rect(284,39,4,5,ink)
 for(let [x,y] of [[219,17],[230,12],[341,37],[170,28]]){rect(x,y,2,1,ink);rect(x+2,y+1,2,1,ink);rect(x+4,y,2,1,ink)}
 let fade=c.createLinearGradient(0,0,208,0);fade.addColorStop(0,'#acedef');fade.addColorStop(.55,'#acedef');fade.addColorStop(1,'#acedef00');rect(0,0,208,h,fade);return
 }
 if([1,2,4,6,10].includes(id)){cloud(9,27);cloud(83,19);for(let i=0;i<w;i+=3){let y=48+6*Math.sin(i/7);rect(i,y,3,22,['','','#b26799','','#218069','','#bb6384','','','','#be5551'][id]||'#51b484')}}
 for(let i=0;i<28;i++){let x=r()*120,y=r()*60;rect(x,y,id==7?12:3,1,'#ffffff99');if(id!=7)rect(x+1,y-1,1,3,'#ffffff99')}
 if(id<3){for(let i=0;i<8;i++)disk(60+Math.cos(i*.785)*21,30+Math.sin(i*.785)*21,3,'#ffed68');disk(60,30,16,ink);disk(60,30,14,'#ff9d26');disk(60,28,12,'#ffe545');rect(54,26,2,6,ink);rect(64,26,2,6,ink);rect(58,33,5,2,ink)}
 if(id===3){c.translate(60,30);c.rotate(.7);rect(-5,13,10,13,'#ff8d45');rect(-2,14,4,9,'#fff392');rect(-16,3,32,14,ink);rect(-14,5,28,9,'#ff575e');for(let i=0;i<8;i++)rect(-i-2,-22+i*3,4+2*i,16,ink);rect(-7,-9,14,22,'white');rect(-4,-15,8,6,'#ff5454');disk(0,0,6,ink);disk(0,0,4,'#58e5ff')}
 if(id===4){island(34,40,34);pine(41,37,9);pine(81,37,7);rect(55,9,3,29,ink);rect(58,10,20,14,ink);rect(58,12,18,10,'#ffca29');rect(58,12,14,3,'#fff88e')}
 if(id===5)for(let [x,y,d] of [[39,36,10],[81,36,10],[60,28,16]])for(let i=-d;i<=d;i++){let a=d-Math.abs(i);rect(x-a,y+i,2*a+1,3,ink);if(a>2){rect(x-a+2,y+i,a-2,2,'#ffacfc');rect(x,y+i,a-2,2,i>0?'#743ec9':'#c358ff')}}
 if(id===6){for(let d of [17,11])for(let i=-9;i<10;i++)for(let k of [-1,1])rect(60+k*d*Math.cos(i/11),21+d*Math.sin(i/11),3,3,ink);for(let i=0;i<13;i++)rect(59-i,23+i*2,4+i*2,2,i%4<2?ink:'white');disk(61,22,6,ink);disk(61,22,4,'#ff443d')}
 if(id===7)[ink,'#ff5755','white','#ff5755','white','#ff5755'].forEach((f,i)=>disk(60,30,22-i*4,f))
 if(id===8)for(let i of [0,1]){rect(48+20*i,15-i*5,5,26,'#69fbe5');disk(45+i*20,41-i*5,7,'#69fbe5');rect(48+10*i,14-i*3,15,8,'#69fbe5')}
 if(id===9)for(let [x,y] of [[47,28],[73,28],[60,18],[60,35]])for(let i=-12;i<12;i++){let a=Math.abs(i)/2|0;rect(x+i,y+a,1,14,ink);rect(x+i,y+a,1,12,i<0?'#18a1ea':'#2354b2');rect(x+i,y-12+a,1,13-2*a,'#71f8ff')}
 if(id===10){
  rect(0,0,120,60,'#1c635d')
  for(let x=0;x<120;x+=14)pine(x,54,10+Math.floor(r()*15))
  island(22,49,48)
  for(let x of [43,76]){
   const f=x===43?'#ffbf50':'#70edff'
   disk(x,33,13,ink);disk(x,33,11,f)
   for(let k of [-1,1]){rect(x+4*k-1,30,3,6,ink);disk(x+5*k,20,5,'#a7ef70')}
  }
 }
}
