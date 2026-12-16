import { describe, it, expect } from 'vitest'
import { parseRelease, releaseLabel } from './release'
import changelog from '../../docs/项目更新说明.md?raw'
import project from '../../package.json'
import lock from '../../package-lock.json'

const version = { schema: 1, app: 'ezgrid', buildId: '0123456789abcdef', version: '0.9.0', commit: 'abc', builtAt: '2026-10-29T09:00:00Z', base: '/EzGridApp/' }
describe('固定版本比较协议', () => {
  it('应用、锁文件与最新一条更新说明使用相同的三段版本号', () => {
    const latest = changelog.split('\n').find(line => line.startsWith('## '))
    expect(project.version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(__APP_BUILD__.version).toBe(project.version)
    expect(lock.version).toBe(project.version)
    expect(lock.packages[''].version).toBe(project.version)
    expect(latest?.match(/^## \d{4}-\d{2}-\d{2} · V([\d.]+)(?:（|\s|$)/)?.[1]).toBe(project.version)
  })
  it('当前与线上按完整构建号比较，同一内容重复构建不会因时间不同误报更新', () => {
    const current = parseRelease(version, '/EzGridApp/')
    const again = parseRelease({ ...version, builtAt: '2026-10-30T09:00:00Z' }, '/EzGridApp/')
    expect(current.buildId).toBe(again.buildId)
    expect(releaseLabel(current)).toBe('0.9.0 · 01234567')
    expect(parseRelease({ ...version, buildId: '0123456789abcdee' }, '/EzGridApp/').buildId).not.toBe(current.buildId)
  })
  it('拒绝HTML、错误站点、路径、格式或缺字段，不将失败检查当作最新', () => {
    for (const value of ['<html>404</html>', null, {}, { ...version, app: 'other' }, { ...version, base: '/' }, { ...version, builtAt: 'bad' }, { ...version, buildId: '' }, { ...version, schema: 99 }]) expect(() => parseRelease(value, '/EzGridApp/')).toThrow()
  })
})
