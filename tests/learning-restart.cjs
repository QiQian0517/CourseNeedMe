const profile = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'cnm-learning-'))
for (const step of ['create', 'disabled', 'restore', 'reindex']) {
  const child = require('node:child_process').spawnSync(require('electron'), ['tests/learning.cjs', step], {
    env: { ...process.env, VD_SMOKE_USERDATA: profile },
    stdio: 'inherit',
    timeout: 45000,
  })
  require('node:assert/strict').equal(child.status, 0)
  if (step === 'restore') {
    const fs = require('node:fs'),
      path = require('node:path')
    for (const suffix of ['', '-wal', '-shm'])
      fs.rmSync(path.join(profile, 'learning', 'workflows.sqlite' + suffix), { force: true })
  }
}
