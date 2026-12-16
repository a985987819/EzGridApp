/**
 * 备份结构版本的单源白名单（2026-12-15，见 docs/历史数据兼容与演进规范.md）。
 *
 * 三个版本维度互相独立，不要混用：
 * - 备份结构 schemaVersion（本文件）：JSON 备份 / 完整台账 Excel 的结构代次
 * - 计算口径版本（ledgerWorkbook 的「计算口径版本」）：只用于提示
 * - 同步协议 protocolVersion：云同步握手用
 *
 * 改结构时：升 CURRENT，把旧版本加进 SUPPORTED_BACKUP_SCHEMA_VERSIONS 并补旧版 fixture。
 */

/** 当前程序写出的备份结构版本 */
export const CURRENT_BACKUP_SCHEMA_VERSION = 15

/** 完整台账 Excel 能读的备份结构版本（台账「备份结构版本」白名单） */
export const SUPPORTED_BACKUP_SCHEMA_VERSIONS: readonly number[] = [11, 12, 13, 14, CURRENT_BACKUP_SCHEMA_VERSION]

/** 结构版本本身合法（1 到当前版本，整数）——旧备份迁移入口用 */
export function isValidBackupSchemaVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= CURRENT_BACKUP_SCHEMA_VERSION
}

/** 完整台账 Excel 的「备份结构版本」是否受支持（字符串版本号先 Number 再传） */
export function isSupportedBackupSchemaVersion(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && SUPPORTED_BACKUP_SCHEMA_VERSIONS.includes(value)
}
