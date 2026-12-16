import { describe, expect, it } from 'vitest'
import {
  CURRENT_BACKUP_SCHEMA_VERSION,
  SUPPORTED_BACKUP_SCHEMA_VERSIONS,
  isSupportedBackupSchemaVersion,
  isValidBackupSchemaVersion,
} from './backupSchemaPolicy'

describe('备份结构版本单源白名单', () => {
  it('当前结构版本是受支持版本列表里的最大值', () => {
    expect(CURRENT_BACKUP_SCHEMA_VERSION).toBe(15)
    expect(Math.max(...SUPPORTED_BACKUP_SCHEMA_VERSIONS)).toBe(CURRENT_BACKUP_SCHEMA_VERSION)
    expect([...SUPPORTED_BACKUP_SCHEMA_VERSIONS]).toEqual([11, 12, 13, 14, 15])
  })

  it('完整台账 Excel 的备份结构版本只认 11–15', () => {
    for (const version of SUPPORTED_BACKUP_SCHEMA_VERSIONS) expect(isSupportedBackupSchemaVersion(version)).toBe(true)
    for (const version of [0, 1, 10, 16, 99, NaN, Infinity, 13.5, '14', null, undefined]) {
      expect(isSupportedBackupSchemaVersion(version)).toBe(false)
    }
  })

  it('旧备份迁移入口只接受 1 到当前版本的整数（含所有旧版）', () => {
    for (const version of [1, 5, 11, 14, 15]) expect(isValidBackupSchemaVersion(version)).toBe(true)
    for (const version of [0, 16, NaN, 13.5, '14', null, undefined]) expect(isValidBackupSchemaVersion(version)).toBe(false)
  })
})
