import { afterEach, expect, it, vi } from 'vitest'
import { readFileAsArrayBuffer, readFileAsText } from './readFile'

afterEach(() => vi.unstubAllGlobals())
it('浏览器缺接口或原生读取异步失败时使用 FileReader', async () => {
  vi.stubGlobal('FileReader', class {
    result: unknown
    onload!: () => void
    readAsText() { this.result = '资产'; this.onload() }
    readAsArrayBuffer() { this.result = new ArrayBuffer(4); this.onload() }
  })
  expect(await readFileAsText({ text: async () => { throw new Error('failed') } } as unknown as File)).toBe('资产')
  expect((await readFileAsArrayBuffer({} as File)).byteLength).toBe(4)
})
it('取消读取能退出等待，允许重新选择', async () => {
  vi.stubGlobal('FileReader', class {
    onabort!: () => void
    readAsText() { this.onabort() }
  })
  await expect(readFileAsText({} as File)).rejects.toThrow('中断')
})
