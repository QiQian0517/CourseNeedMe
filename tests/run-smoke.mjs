// 冒烟测试编排：准备目录、启动本地测试站点、运行应用内的冒烟测试、汇总报告。
// 用法：npm run test:smoke（需先 npm run build 与 npm run setup:fixtures）
//      npm run test:smoke:dev —— 不用构建，直接测 `electron-vite dev`（即 npm run dev 走的那条路）
import { spawn } from 'node:child_process'
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startTestServer } from './server.mjs'

const require = createRequire(import.meta.url)
const projectRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const packaged = process.env.VD_PACKAGE_EXE
const artifacts = join(projectRoot, 'tests', 'artifacts', ...(packaged ? ['packaged'] : []))
const TIMEOUT_MS = 8 * 60 * 1000

await rm(artifacts, { recursive: true, force: true })
const downloads = join(artifacts, 'downloads')
const userdata = join(artifacts, 'userdata')
await mkdir(downloads, { recursive: true })
await mkdir(userdata, { recursive: true })

const server = await startTestServer()
console.log(`测试站点：页面源 ${server.a}，媒体源 ${server.b}`)

// 留一个刚释放的端口给「连接被拒绝」的场景。
const dead = await new Promise((resolve) => {
  const probe = createServer()
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address()
    probe.close(() => resolve(`http://127.0.0.1:${port}/`))
  })
})

const env = {
  ...process.env,
  FFMPEG_PATH: '',
  VD_SMOKE_USERDATA: userdata,
  VD_SMOKE_A: server.a,
  VD_SMOKE_B: server.b,
  VD_SMOKE_DEAD: dead,
  VD_SMOKE_OUT: artifacts,
  VD_SMOKE_DOWNLOADS: downloads,
  // 转写测试用的识别模型（setup:fixtures 下载好）和语音素材目录
  VD_SMOKE_MODELS: join(projectRoot, 'tests', 'fixtures', 'models'),
  VD_SMOKE_ASR: join(projectRoot, 'tests', 'fixtures', 'asr')
}
// 测试确认删除时只能操作副本，避免改动下载好的测试素材。
if (process.argv.includes('--model-delete')) {
  const copy = join(artifacts, 'disposable-models')
  await cp(env.VD_SMOKE_MODELS, copy, { recursive: true })
  env.VD_SMOKE_MODELS = copy
}
if (process.argv.includes('--fresh-model')) {
  env.VD_SMOKE_MODELS = join(artifacts, 'fresh-models')
  env.VD_SMOKE_ONLY = '启动：界面,转写：首次联网下载,转写：切换识别模型'
}
// 默认测试构建产物；加 --dev 时改测 `electron-vite dev`（界面由开发服务器提供）。
const devMode = process.argv.includes('--dev')
const command = devMode
  ? { file: process.execPath, args: [join(projectRoot, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js'), 'dev', '--', '--smoke'] }
  : packaged ? { file: packaged, args: ['--smoke'] }
  : { file: require('electron'), args: [projectRoot, '--smoke'] }
if (devMode) console.log('开发模式：electron-vite dev')

const child = spawn(command.file, command.args, {
  cwd: projectRoot,
  env,
  stdio: ['ignore', 'pipe', 'pipe']
})

const logChunks = []
const started = Date.now()

function onOutput(chunk, stream) {
  const text = chunk.toString('utf8')
  logChunks.push(text)
  // Chromium 自身的日志行以 "[进程号:" 开头，与测试无关，不回显。
  for (const line of text.split('\n')) {
    if (line.trim() && !/^\[\d+:[^\]]*\]/.test(line)) process.stdout.write(`${stream} ${line}\n`)
  }
}
child.stdout.on('data', (chunk) => onOutput(chunk, ''))
child.stderr.on('data', (chunk) => onOutput(chunk, '[stderr]'))

const timer = setTimeout(() => {
  process.stdout.write(`\n总耗时超过 ${TIMEOUT_MS / 1000} 秒，强制结束。\n`)
  child.kill()
}, TIMEOUT_MS)

child.on('error', (err) => {
  clearTimeout(timer)
  process.stdout.write(`无法启动 Electron：${err.message}\n`)
  process.exitCode = 1
})

child.on('close', async (code, signal) => {
  clearTimeout(timer)
  await mkdir(artifacts, { recursive: true })
  await writeFile(join(artifacts, 'run.log'), Buffer.concat(logChunks.map((chunk) => Buffer.from(chunk, 'utf8'))))

  let report = null
  try {
    report = JSON.parse(await readFile(join(artifacts, 'report.json'), 'utf8'))
  } catch {
    report = null
  }
  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  process.stdout.write('\n')
  if (report) {
    for (const check of report.checks) {
      if (check.status === 'fail') process.stdout.write(`失败：${check.name}\n      ${check.error}\n`)
    }
    process.stdout.write(`冒烟测试：${report.passed} 通过，${report.failed} 失败，用时 ${seconds} 秒\n`)
  } else {
    process.stdout.write(`冒烟测试没有生成报告（退出码 ${code ?? signal}，用时 ${seconds} 秒），请查看 tests/artifacts/run.log\n`)
  }
  const shots = (await readdir(artifacts).catch(() => [])).filter((name) => name.endsWith('.png'))
  if (shots.length) process.stdout.write(`截图（${shots.length} 张）：tests/artifacts/${shots.join(', ')}\n`)

  await server.close()
  process.exit(report ? (report.failed ? 1 : 0) : code ?? 1)
})
