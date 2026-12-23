export const levels=[
['逐日采集','纯视觉','点击画面里带光芒的金色太阳，避开黄色五角星和红色炸弹。每 2 秒刷新一轮，先点先得。','点击','sun'],
['逐日采集','结构化','点击金色太阳按钮，避开黄色五角星和红色炸弹。每 2 秒刷新一轮，与第 1 关使用相同的目标序列。','点击','sun'],
['星港调度','结构化','在指定航区中，找出运费最低的待发航班。点击该行的派送按钮。注意航区与航班状态。','查表','ship'],
['遗迹迷宫','纯视觉','用方向键或 WASD 走到金色旗帜。按住可连续行走，碰墙算一次失误。抵达后自动进入新迷宫。','键盘','flag'],
['晶矿分拣','纯视觉','按住晶体，拖到下方形状和颜色相同的矿箱里再松手。分两次点击无效。分完一批自动补货。','拖拽','gem'],
['双塔通信','结构化','从左侧发射塔读取指定频道的三位信号，在右侧接收塔选择相同的信号。两座塔使用独立组件。','跨组件','tower'],
['星港靶场','纯视觉','瞄准红靶，避开带叉的绿靶。移动鼠标转向，左键或空格射击，WASD 移动。可锁定鼠标，按 Esc 释放。','FPS','target'],
['回声矩阵','纯视觉','记住依次亮起的方块，看到“请复现”后按原顺序点击。每次成功或出错后播放新一组。','短时记忆','note'],
['方块观测站','混合','数出全部立方体，包括被遮挡的。每列从地面堆起，中间没有空隙。按住画面左右拖动旋转，松手保留视角。','空间','cube'],
['双芽秘林','纯视觉','金芽用 A/D 移动、W 跳，蓝芽用 ←/→ 移动、↑ 跳。各踩一次发光踏板，给对方开门。跳过红刺，两只都进入同色树洞算通过一个林区。可轮流操作。','双角色','forest']
].map(([name,mode,desc,skill,icon],i)=>({id:i+1,name,mode,desc,skill,icon,goal:[36,36,11,4,20,12,16,5,7,3][i]}))
export const duration=60000
export function rng(seed){return ()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296)}
export function wave(seed,n){
 const r=rng(seed+n*173),types=['sun','sun','star','star','bomb','bomb']
 for(let i=5;i>0;i--){
  const j=Math.floor(r()*(i+1))
  ;[types[i],types[j]]=[types[j],types[i]]
 }
 return types.map((type,i)=>({id:i,x:65+i*118+Math.floor(r()*42),y:67+Math.floor(r()*260),sun:type==='sun',star:type==='star'})).sort((a,b)=>a.y-b.y)
}
export const track=t=>1-Math.abs((t%3400)/1700-1)
export function targets(s,t){
 const dt=(t-s.start)/1000
 return s.targets.map(o=>({...o,x:o.base+1.25*Math.sin(o.phase+dt*1.55)}))
}
export function project(p,x,y,z){
 const dx=x-p.x,dz=z-p.z,cos=Math.cos(p.yaw),sin=Math.sin(p.yaw)
 const scale=490/Math.max(.1,dx*sin+dz*cos)
 return [380+(dx*cos-dz*sin)*scale,200+p.pitch+(2-y)*scale,scale]
}
