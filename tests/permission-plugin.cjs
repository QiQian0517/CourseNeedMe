const fs = require('node:fs')
const path = require('node:path')

const id = 'permission-fixture'
const prompt = '【测试】测试插件提示词。'

async function installPermissionPlugin({ ui, dir, assert }) {
  const folder = path.join(dir, 'plugins', id)
  fs.mkdirSync(folder, { recursive: true })
  const manifest = {
    apiVersion: 1,
    id,
    name: '权限测试插件',
    version: '1.0.0',
    author: 'tester',
    description: '测试插件注册权限和提示词。',
    keywords: ['测试'],
    matches: [],
    scripts: [],
    styles: [],
    permissions: [
      {
        key: 'verification',
        label: '允许 AI 执行测试操作',
        description: '仅用于测试插件权限和单次确认流程。每次都要单独确认。',
        risk: 'security',
        modes: ['off', 'ask'],
      },
    ],
    prompts: [prompt],
  }
  fs.writeFileSync(path.join(folder, 'plugin.json'), JSON.stringify(manifest, null, 2))
  let state = await ui('plugins.refresh')
  const item = state.items.find((entry) => entry.id === id)
  assert(item, 'permission plugin not discovered')
  assert.equal(item.enabled, false)
  assert.equal(item.permissions.length, 1)
  assert.equal(item.permissions[0].key, 'verification')
  assert.deepEqual(item.permissions[0].modes, ['off', 'ask'])
  assert.deepEqual(item.prompts, [prompt])
  state = await ui('plugins.toggle', id, true, item.revision)
  assert.equal(state.items.find((entry) => entry.id === id).enabled, true)
  return { id, prompt, revision: item.revision }
}

module.exports = { installPermissionPlugin }
