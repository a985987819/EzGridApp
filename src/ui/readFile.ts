/**
 * 文件读取兜底（V9.87）。
 *
 * 背景：个别手机 WebView / 旧版 iOS Safari、微信内置浏览器没有实现
 * `File.prototype.text()` / `File.prototype.arrayBuffer()`；直接调用会在
 * `onChange` 里同步抛 `TypeError`，被吞掉后界面「点了选文件却毫无反应」。
 * 这里统一用 `FileReader` 兜底，保证任何环境都能读到内容，读失败也会 reject
 * 到调用方的 catch、弹出明确提示，而不是静默。
 */

export async function readFileAsText(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    try {
      return await file.text()
    } catch {
      /* 少数实现有 .text 但调用即抛，退回 FileReader */
    }
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onabort = () => reject(new Error('文件读取中断，请重新选择'))
    reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'))
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('无法读取文件内容'))
    try {
      reader.readAsText(file)
    } catch (e) {
      reject(e instanceof Error ? e : new Error(String(e)))
    }
  })
}

export async function readFileAsArrayBuffer(file: File): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === 'function') {
    try {
      return await file.arrayBuffer()
    } catch {
      /* 退回 FileReader */
    }
  }
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader()
    reader.onabort = () => reject(new Error('文件读取中断，请重新选择'))
    reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'))
    reader.onload = () => {
      const result = reader.result
      if (result instanceof ArrayBuffer) resolve(result)
      else reject(new Error('读取文件失败：结果不是二进制数据'))
    }
    try {
      reader.readAsArrayBuffer(file)
    } catch (e) {
      reject(e instanceof Error ? e : new Error(String(e)))
    }
  })
}
