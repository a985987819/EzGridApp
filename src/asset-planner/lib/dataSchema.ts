/**
 * 资产规划（asset-planner）数据文档的版本单源 —— 见 docs/历史数据兼容与演进规范.md。
 *
 * CloudDocument.version 目前是 2；dataMigration 的旧全局文档写 1。
 * 之后改文档结构：升 ASSET_PLANNER_DOCUMENT_VERSION，并把旧版加入
 * SUPPORTED_ASSET_PLANNER_DOCUMENT_VERSIONS。读取端只在这里判断。
 */
export const ASSET_PLANNER_DOCUMENT_VERSION = 2
/** 只用于本机三项缓存，文件和云文档版本独立。 */
export const ASSET_LOCAL_VERSION = 1

/** applyDocument / importDocument 可接受的文档版本 */
export const SUPPORTED_ASSET_PLANNER_DOCUMENT_VERSIONS: readonly number[] = [1, 2] as const

export function isSupportedAssetPlannerDocumentVersion(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && SUPPORTED_ASSET_PLANNER_DOCUMENT_VERSIONS.includes(value)
}
