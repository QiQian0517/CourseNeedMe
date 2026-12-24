const fs = require('node:fs')
const path = require('node:path')

require('./learning-harness.cjs')(async ({ ui, raw, view, shell, wait, assert, dir }) => {
  const id = 'learning-pack-fixture'
  const folder = path.join(dir, 'plugins', id)
  const memoryMarkdown = `---
title: 内置经验标题
category: 浏览器操作
type: pitfall
tags:
  - 内置
  - 测试
when: 测试插件内置记忆时
---
原始记忆正文：先确认目标再点击。`
  const skillMarkdown = `---
name: pack-demo-skill
description: 插件内置技能适用条件
---
# 步骤
先读取快照，再执行操作。`
  const manifest = {
    apiVersion: 1,
    id,
    name: '内置资料插件',
    author: 'tester',
    version: '1.0.0',
    description: '测试插件内置记忆与 SKILL。',
    keywords: ['测试', '记忆', 'SKILL'],
    matches: [],
    scripts: [],
    styles: [],
    learning: {
      memory: ['memory/demo.md'],
      skills: ['skills/pack-demo-skill/SKILL.md'],
    },
  }
  fs.mkdirSync(path.join(folder, 'memory'), { recursive: true })
  fs.mkdirSync(path.join(folder, 'skills', 'pack-demo-skill'), { recursive: true })
  fs.writeFileSync(path.join(folder, 'plugin.json'), JSON.stringify(manifest, null, 2))
  fs.writeFileSync(path.join(folder, 'memory', 'demo.md'), memoryMarkdown)
  fs.writeFileSync(path.join(folder, 'skills', 'pack-demo-skill', 'SKILL.md'), skillMarkdown)

  const call = (name, op, args = {}) => raw(name, { op, args })
  const memory = (op, args) => call('memory', op, args)
  const skill = (op, args) => call('skill', op, args)
  const itemState = async () => (await ui('plugins.state')).items.find((p) => p.id === id)
  const until = async (fn, msg) => {
    for (let i = 0; i < 100; i++) {
      if (await fn()) return
      await wait(100)
    }
    throw Error(msg)
  }
  const exists = (selector) => view('!!document.querySelector(' + JSON.stringify(selector) + ')')

  let state = await ui('plugins.refresh')
  let item = state.items.find((p) => p.id === id)
  assert(item, 'learning plugin discovered')
  assert.equal(item.enabled, false)
  assert.deepEqual(item.learning, manifest.learning)
  state = await ui('plugins.toggle', id, true, item.revision)
  item = state.items.find((p) => p.id === id)
  assert.equal(item.enabled, true)

  let memories = await memory('find', { status: 'all' })
  assert.equal(memories.total, 1)
  assert.equal(memories.items[0].title, '内置经验标题')
  assert.equal(memories.items[0].pack, id)
  let memoryId = memories.items[0].id
  assert((await memory('get', { id: memoryId })).body.includes('先确认目标再点击'))
  let skills = await skill('find', { status: 'all' })
  assert.equal(skills.total, 1)
  assert.equal(skills.items[0].name, 'pack-demo-skill')
  let skillId = skills.items[0].id
  assert((await skill('get', { id: skillId })).body.includes('先读取快照'))

  // 编辑内置记忆后关闭插件：记录不装载但保留；重新开启后编辑仍在。
  await memory('save', { id: memoryId, expectedRevision: 1, body: '用户修改后的记忆' })
  state = await ui('plugins.toggle', id, false, item.revision)
  assert.equal((await memory('find', { status: 'all' })).total, 0)
  assert.equal((await skill('find', { status: 'all' })).total, 0)
  assert(fs.existsSync(path.join(dir, 'learning', 'memories', memoryId + '.md')))
  assert(fs.existsSync(path.join(dir, 'learning', 'skills', 'pack-demo-skill', 'SKILL.md')))
  await wait(300)
  item = await itemState()
  await ui('plugins.toggle', id, true, item.revision)
  memories = await memory('find', { status: 'all' })
  assert.equal(memories.total, 1)
  assert.equal((await memory('get', { id: memoryId })).body, '用户修改后的记忆')

  // 插件设置里的重置按钮恢复被修改的内置资料。
  await skill('save', { id: skillId, expectedRevision: 1, markdown: skillMarkdown.replace('先读取快照', '被改坏') })
  shell.send('vd:event', { type: 'show-view', payload: 'extensions' })
  await until(() => exists(`[data-extension=${id}] .extension-settings`), 'plugin settings entry')
  await view(`document.querySelector('[data-extension=${id}] .extension-settings').click()`)
  await until(() => exists(`[data-plugin-learning=${id}]`), 'plugin learning section')
  const text = () => view(`document.querySelector('[data-plugin-learning=${id}]').innerText`)
  assert((await text()).includes('重置记忆'), await text())
  assert((await text()).includes('重置SKILL'), await text())
  await view(`document.querySelector('[data-plugin-learning=${id}] [data-plugin-reset=memory]').click()`)
  await until(async () => (await memory('get', { id: memoryId })).body === '原始记忆正文：先确认目标再点击。', 'memory reset')
  await view(`document.querySelector('[data-plugin-learning=${id}] [data-plugin-reset=skill]').click()`)
  await until(async () => (await skill('get', { id: skillId })).body.includes('先读取快照'), 'skill reset')
  assert(!(await skill('get', { id: skillId })).body.includes('被改坏'))

  // 删除条目后重置可恢复；删除插件后记录保留且不装载，重新安装开启后可恢复。
  const revBeforeTamper = (await memory('get', { id: memoryId })).revision
  await memory('save', { id: memoryId, expectedRevision: revBeforeTamper, body: '再次改坏' })
  await view(`document.querySelector('[data-plugin-learning=${id}] [data-plugin-reset=memory]').click()`)
  await until(async () => (await memory('get', { id: memoryId })).body === '原始记忆正文：先确认目标再点击。', 'memory reset again')
  const revBeforeDelete = (await memory('get', { id: memoryId })).revision
  await memory('save', { id: memoryId, expectedRevision: revBeforeDelete, body: '删除插件前保留的记忆' })
  const backup = path.join(dir, 'plugin-copy')
  fs.cpSync(folder, backup, { recursive: true })
  item = await itemState()
  await ui('plugins.remove', id, item.revision)
  assert.equal((await memory('find', { status: 'all' })).total, 0)
  assert.equal((await skill('find', { status: 'all' })).total, 0)
  fs.cpSync(backup, folder, { recursive: true })
  await ui('plugins.refresh')
  await until(async () => !!(await itemState()), 'plugin rediscovered')
  item = await itemState()
  assert.equal(item.enabled, false)
  await ui('plugins.toggle', id, true, item.revision)
  memories = await memory('find', { status: 'all' })
  assert.equal(memories.total, 1)
  assert.equal((await memory('get', { id: memoryId })).body, '删除插件前保留的记忆')
  skills = await skill('find', { status: 'all' })
  assert.equal(skills.total, 1)
  console.log('plugin learning pack passed')
})
