import http from 'node:http'
import fs from 'node:fs'
import {randomUUID,randomInt} from 'node:crypto'
import {create} from './engine.mjs'
import {duration} from './public/levels.mjs'
import {fileURLToPath} from 'node:url'
process.chdir(fileURLToPath(new URL('.',import.meta.url)))
const runs=new Map(),file='results/scores.jsonl'
fs.mkdirSync('results',{recursive:true})
const history=()=>fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(x=>JSON.parse(x)):[]
const pair=randomInt(1e8)
function advance(r){
 const now=performance.now()
 if(!r.done&&!r.paused)r.t=Math.min(duration,r.t+now-r.last)
 r.last=now
 if(!r.done&&r.t>=duration)finish(r,'complete')
}
function finish(r,status){
 if(r.done)return
 r.done=status
 const {forbidden,missed,good,bad,score,actions,seed,id}=r.game.view(r.t)
 fs.appendFileSync(file,JSON.stringify({date:new Date(),forest:id===10,duration,forbidden,missed,id,seed,good,bad,score,actions,ms:Math.round(r.t),status,events:r.events})+'\n')
}
setInterval(()=>{for(const [key,r] of runs){advance(r);if(performance.now()-r.seen>1800000){finish(r,'aborted');runs.delete(key)}}},500).unref()
const server=http.createServer(async(req,res)=>{
 const url=req.url,send=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(data))}
 if(req.headers.host!=='127.0.0.1:'+server.address().port || (req.headers.origin&&req.headers.origin!=='http://'+req.headers.host))return send({},403)
 try{
 if(req.method==='GET'){
  if(url==='/history')return send(history().map(({events,...r})=>r).reverse())
  if(!['/','/style.css','/app.mjs','/art.mjs','/fps.mjs','/forest.mjs','/levels.mjs','/tower.html'].includes(url))return send({},404)
  res.writeHead(200,{'Content-Type':(url.endsWith('mjs')?'text/javascript':url.endsWith('css')?'text/css':'text/html')+'; charset=utf-8','Cache-Control':'no-store','X-Frame-Options':'SAMEORIGIN'})
  return res.end(fs.readFileSync('public'+(url==='/'?'/index.html':url)))
 }
 if(req.method!=='POST'||req.headers['content-type']!=='application/json')return send({},403)
 let body='';for await(const chunk of req){body+=chunk;if(body.length>512)return send({},413)}
 const a=JSON.parse(body)
 let key=a.key
 if(url==='/start'){
  if(!Number.isInteger(a.id)||a.id<1||a.id>10)return send({},400)
  key=randomUUID()
  runs.set(key,{game:create(a.id,a.id<=2?pair:randomInt(1e8)),last:performance.now(),seen:performance.now(),t:0,events:[]})
 }
 const r=runs.get(key);if(!r)return send({},404)
 advance(r);r.seen=r.last
 let ok=null
 if(!r.done){
  if(url==='/pause'){if(r.game.view(r.t).id===10)r.game.act({i:0},r.t);r.paused=true}
  if(url==='/resume')r.paused=false
  if(url==='/abort')finish(r,'aborted')
  if(url==='/act'&&!r.paused&&a.round===r.game.view(r.t).round){
   ok=r.game.act(a,r.t)
   if(ok!==null)r.events.push([Math.round(r.t),a.i,a.pose??a.box??null,ok])
  }
 }
 send({...r.game.view(r.t),key,ok,done:r.done,paused:!!r.paused})
 }catch{send({error:'请求失败'},400)}
})
let port=Number(process.env.PORT||18736)
server.on('error',e=>{if(e.code==='EADDRINUSE'&&port<18756)listen(++port);else throw e})
function listen(p){server.listen(p,'127.0.0.1')}
server.on('listening',()=>console.log('http://127.0.0.1:'+server.address().port+'/'))
listen(port)
