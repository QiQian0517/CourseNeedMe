import { LearningLibrary } from '../src/main/automation/workflows/library.ts'
import { parsePackMemory, parsePackSkill } from '../src/main/automation/workflows/pack.ts'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cnm-learning-pack-'))
const lib = new LearningLibrary(root)
const memoryText = `---
title: 插件内置经验
category: 浏览器操作
type: pitfall
tags:
  - 验证码
  - iframe
when: 测试内置记忆时
---
原始记忆正文：先看截图再点击。`
const skillText = `---
name: demo-pack-skill
description: 插件内置 SKILL 的适用条件
---
# 步骤
先查快照，再操作。`
const originalMemory = parsePackMemory('demo-pack', 'memory/demo.md', memoryText)
const originalSkill = parsePackSkill('demo-pack', 'skills/demo-pack-skill/SKILL.md', skillText)
const makePack = (enabled, memory = originalMemory, skill = originalSkill) => ({
  id: 'demo-pack',
  name: '演示插件',
  revision: 'rev-1',
  enabled,
  memory: [memory],
  skills: [skill],
})
const request = (name, args = {}) => lib.request(name, args)

lib.syncPacks([makePack(true)])
let foundMemory = request('memory_find', { query: '原始记忆', status: 'all' })
assert.equal(foundMemory.total, 1)
assert.equal(foundMemory.items[0].id, originalMemory.id)
assert.equal(foundMemory.items[0].title, '插件内置经验')
assert.equal(foundMemory.items[0].pack, 'demo-pack')
const localMemory = lib.request('memory_find', { query: '原始记忆', status: 'all' }, true)
assert.equal(localMemory.items[0].source, '插件 · 演示插件')
let foundSkill = request('workflow_find', { query: '快照', status: 'all' })
assert.equal(foundSkill.total, 1)
assert.equal(foundSkill.items[0].id, originalSkill.id)
assert.equal(foundSkill.items[0].name, 'demo-pack-skill')
assert(fs.existsSync(path.join(root, 'memories', originalMemory.id + '.md')))
assert(fs.existsSync(path.join(root, 'skills', 'demo-pack-skill', 'SKILL.md')))

// 编辑后关闭插件：记录保留但不装载，重新开启后保留编辑。
request('memory_save', { id: originalMemory.id, expectedRevision: 1, body: '用户修改后的正文' })
lib.syncPacks([makePack(false)])
assert.equal(request('memory_find', { query: '正文', status: 'all' }).total, 0)
assert.equal(request('workflow_find', { query: '快照', status: 'all' }).total, 0)
assert.throws(() => lib.lookup(originalMemory.id))
assert(fs.existsSync(path.join(root, 'memories', originalMemory.id + '.md')))
lib.syncPacks([makePack(true)])
foundMemory = request('memory_find', { query: '修改后', status: 'all' })
assert.equal(foundMemory.total, 1)
assert.equal(request('memory_get', { id: originalMemory.id }).body, '用户修改后的正文')

// 删除插件：记录保留但不装载；重新装回后恢复，已删除的条目由原版补回。
lib.syncPacks([])
assert.equal(request('memory_find', { status: 'all' }).total, 0)
assert.equal(request('workflow_find', { status: 'all' }).total, 0)
lib.syncPacks([makePack(true)])
assert.equal(request('memory_find', { query: '修改后', status: 'all' }).total, 1)
// 清空一条内置记忆后重新同步，原版会补回。
request('memory_manage', { id: originalMemory.id, expectedRevision: 2, action: 'trash' })
lib.purge(originalMemory.id, 3)
assert.throws(() => lib.lookup(originalMemory.id))
lib.syncPacks([makePack(true)])
assert.equal(request('memory_find', { query: '先看截图', status: 'all' }).total, 1)
assert.equal(request('memory_get', { id: originalMemory.id }).body, originalMemory.body)
assert.equal(request('memory_get', { id: originalMemory.id }).revision, 1)

// 修改与删除内置资料后，重置按钮恢复到插件原版。
request('memory_save', { id: originalMemory.id, expectedRevision: 1, body: '被改坏的内容' })
request('workflow_save', { id: originalSkill.id, expectedRevision: 1, markdown: skillText.replace('先查快照', '被改坏') })
fs.rmSync(path.join(root, 'skills', 'demo-pack-skill', 'SKILL.md'), { force: true })
assert.equal(lib.resetPack('demo-pack', 'memory'), 1)
assert.equal(lib.resetPack('demo-pack', 'workflow'), 1)
assert.equal(request('memory_get', { id: originalMemory.id }).body, originalMemory.body)
assert.equal(request('memory_get', { id: originalMemory.id }).revision, 3)
const resetSkill = request('workflow_get', { id: originalSkill.id })
assert(resetSkill.body.includes('先查快照'))
assert(fs.existsSync(path.join(root, 'skills', 'demo-pack-skill', 'SKILL.md')))
assert.equal(fs.readFileSync(path.join(root, 'skills', 'demo-pack-skill', 'SKILL.md'), 'utf8'), skillText)

// 插件更新原版后，内置资料跟随更新。
const updatedMemory = parsePackMemory('demo-pack', 'memory/demo.md', memoryText.replace('原始记忆正文', '新版原版正文'))
lib.syncPacks([makePack(true, updatedMemory, originalSkill)])
assert.equal(request('memory_get', { id: originalMemory.id }).body, '新版原版正文：先看截图再点击。')
lib.close()
fs.rmSync(root, { recursive: true, force: true })
console.log('PASS learning pack: register, edit, disable, delete/recover, reset, update')
