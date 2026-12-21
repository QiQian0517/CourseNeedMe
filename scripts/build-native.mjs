import { spawnSync } from 'node:child_process'

if (process.platform === 'win32') {
  const result = spawnSync('dotnet', ['build', 'native/windows/NativeBrowser.csproj', '-c', 'Release', '--nologo'], {
    stdio: 'inherit', windowsHide: true
  })
  if (result.error) console.error('Windows 原生浏览窗口需要 .NET SDK', result.error.message)
  process.exitCode = result.status ?? 1
}
