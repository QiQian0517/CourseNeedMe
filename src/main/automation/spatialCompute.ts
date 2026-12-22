import { Worker } from 'node:worker_threads'

// Only the fixed bootstrap runs in Node. Client source is data for the separate WASM VM.
const bootstrap = String.raw`
const {parentPort,workerData:d}=require('node:worker_threads')
;(async()=>{
 const Q=await require(d.module).getQuickJS()
 const rt=Q.newRuntime()
 rt.setMemoryLimit(16777216)
 rt.setMaxStackSize(262144)
 const vm=rt.newContext()
 try{
 // Context initialization is host setup, not user code. The outer watchdog still bounds startup.
 const end=performance.now()+d.ms
 rt.setInterruptHandler(()=>performance.now()>end)
 const result=vm.evalCode('JSON.stringify((function(input){"use strict";'+(d.spatial?'const {points,items,unit}=input;':'')+'\n'+d.source+'\n})(JSON.parse('+JSON.stringify(d.json)+')))')
 if(result.error){result.error.dispose();throw Error()}
 try{
 if(vm.typeof(result.value)!=='string')throw Error()
 const out=vm.getString(result.value)
 if((d.spatial?out.length:Buffer.byteLength(out))>65536)throw Error()
 parentPort.postMessage(out)
 }finally{result.value.dispose()}
 }finally{vm.dispose();rt.dispose()}
})().catch(()=>parentPort.postMessage(null))
`
export async function spatialCompute(source: string, input: unknown, verify: () => void,ms=300,spatial=true) {
  verify()
  const worker = new Worker(bootstrap, {
    eval: true,
    workerData: { module: require.resolve('quickjs-emscripten'), source, ms, spatial, json: JSON.stringify(input) },
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  let watchdog: ReturnType<typeof setInterval> | undefined
  try {
    const value = await new Promise((resolve, reject) => {
      const fail = () => reject(Error('BUDGET_EXCEEDED'))
      timer = setTimeout(fail, 2500)
      watchdog = setInterval(() => {
        try {
          verify()
        } catch (error) {
          reject(error)
        }
      }, 50)
      worker
        .once('error', fail)
        .once('exit', fail)
        .once('message', (message) => {
          try {
            if (typeof message !== 'string') return fail()
            resolve(JSON.parse(message))
          } catch {
            fail()
          }
        })
    })
    verify()
    return { value }
  } finally {
    clearInterval(watchdog)
    clearTimeout(timer)
    void worker.terminate()
  }
}
