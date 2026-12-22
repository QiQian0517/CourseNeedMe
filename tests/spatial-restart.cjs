const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cnm-spatial-restart-'))
for (const phase of [0, 1, 2]) {
  const result = spawnSync(
    require('electron'),
    [path.resolve(__dirname, 'spatial.cjs'), '--lifecycle', String(phase)],
    {
      stdio: 'inherit',
      env: { ...process.env, VD_SMOKE_USERDATA: profile },
      timeout: 45000,
    },
  )
  assert.equal(result.status, 0)
}
console.log('Spatial extension state persisted through two restarts')
