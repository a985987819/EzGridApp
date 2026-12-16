/**
 * CSV 序列化。文件落盘统一走 ui/saveFile（V9.120 的保存层：iOS 独立 PWA 用它走系统分享）。
 */
export function toCsv(rows: (string | number | null | undefined)[][]): string {
  return rows
    .map((r) =>
      r
        .map((cell) => {
          const s = cell === null || cell === undefined ? '' : String(cell)
          return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
        })
        .join(','),
    )
    .join('\r\n')
}
