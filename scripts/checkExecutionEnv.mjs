import { execFileSync } from 'node:child_process'
import { createConnection } from 'node:net'
import { existsSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

const root = process.cwd()
const packagePath = resolve(root, 'package.json')
const agentsPath = resolve(root, 'AGENTS.md')
const result = {
  cwd: root,
  package: existsSync(packagePath),
  node: process.version,
  npm: '',
  git: '',
  agentsBytes: existsSync(agentsPath) ? statSync(agentsPath).size : null,
  port5173: false,
}

if (!result.package) {
  console.error('[exec-check] 当前目录不是项目根目录，缺少 package.json')
  process.exitCode = 1
} else {
  try {
    const npmCommand = process.platform === 'win32' ? process.env.ComSpec : 'npm'
    const npmArgs = process.platform === 'win32' ? ['/d', '/c', 'npm.cmd', '--version'] : ['--version']
    result.npm = execFileSync(npmCommand, npmArgs, { encoding: 'utf8' }).trim()
  } catch { result.npm = 'unavailable' }
  try { result.git = execFileSync('git.exe', ['status', '--porcelain'], { encoding: 'utf8' }).trim() ? 'dirty' : 'clean' } catch { result.git = 'unavailable' }
}

await new Promise(resolveResult => {
  const socket = createConnection({ host: '127.0.0.1', port: 5173 })
  socket.setTimeout(250)
  socket.once('connect', () => { result.port5173 = true; socket.destroy(); resolveResult() })
  socket.once('error', resolveResult)
  socket.once('timeout', () => { socket.destroy(); resolveResult() })
})

console.log(JSON.stringify(result, null, 2))
