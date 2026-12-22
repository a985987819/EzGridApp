import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

/**
 * PWA 导出稳定性静态守卫（2026-12-15 用户要求：任何功能改动都不能再把导出改坏）。
 *
 * 导出只有两个底层文件可以用 DOM 下载/Blob URL；其它任何页面一律走 saveFileNotice。
 * 这个测试不验证实际下载，只防「有人绕回旧的 a.download 写法 / 直调底层 saveText 不弹提示」的回归。
 * 真实 iOS standalone 通道由 src/ui/saveFile.spec.ts 和 e2e/exportSave.mjs 验证。
 */

const SRC = join(process.cwd(), 'src')

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...sourceFiles(full))
    else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.spec.ts')) out.push(full)
  }
  return out
}

const rel = (file: string) => relative(SRC, file).split(sep).join('/')

describe('PWA 导出稳定性守卫', () => {
  it('原生文件控件和读取兜底集中维护，禁止新增隐藏的导入控件', () => {
    const inputs = sourceFiles(SRC).filter(file => /type=['"]file['"]/.test(readFileSync(file, 'utf8'))).map(rel)
    expect(inputs).toEqual(['ui/FilePicker.tsx'])
    const direct = sourceFiles(SRC).filter(file => /new FileReader\(|\bfile\.(?:text|arrayBuffer)\(/.test(readFileSync(file, 'utf8'))).map(rel)
    expect(direct).toEqual(['ui/readFile.ts'])
  })

  it('只有 src/ui/saveFile.ts 可以创建 blob URL / a.download 锚点', () => {
    const hits: string[] = []
    for (const file of sourceFiles(SRC)) {
      const text = readFileSync(file, 'utf8')
      if (/URL\.createObjectURL|\.download\s*=|anchorDownload|triggerDownload/.test(text)) hits.push(rel(file))
    }
    expect(hits.sort()).toEqual(['ui/saveFile.ts'])
  })

  it('底层 saveText/saveBytes/saveBlob 只允许 saveFile 两个文件使用，页面必须走 *WithNotice', () => {
    const hits: string[] = []
    for (const file of sourceFiles(SRC)) {
      const text = readFileSync(file, 'utf8')
      if (/\bsave(?:Text|Bytes|Blob)\s*\(/.test(text)) hits.push(rel(file))
    }
    expect(hits.sort()).toEqual(['ui/saveFile.ts', 'ui/saveFileNotice.ts'])
  })

  it('每个导出调用点都 import 了 saveFileNotice 的统一入口', () => {
    const callers = sourceFiles(SRC).filter((file) => {
      const text = readFileSync(file, 'utf8')
      return /save(?:Text|Bytes|Blob)WithNotice\s*\(/.test(text) && rel(file).startsWith('ui/') === false
    })
    expect(callers.length).toBeGreaterThanOrEqual(10)
    for (const file of callers) {
      const text = readFileSync(file, 'utf8')
      expect(text, rel(file)).toMatch(/from ['"][^'"]*ui\/saveFileNotice['"]/)
    }
  })
})
