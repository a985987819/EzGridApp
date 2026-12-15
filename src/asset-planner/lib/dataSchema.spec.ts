import { describe, expect, it } from 'vitest';
import {
  ASSET_PLANNER_DOCUMENT_VERSION,
  SUPPORTED_ASSET_PLANNER_DOCUMENT_VERSIONS,
  isSupportedAssetPlannerDocumentVersion,
} from './dataSchema';

describe('资产规划数据文档版本', () => {
  it('当前版本与受支持列表一致（含 v1 旧文档）', () => {
    expect(ASSET_PLANNER_DOCUMENT_VERSION).toBe(2);
    expect([...SUPPORTED_ASSET_PLANNER_DOCUMENT_VERSIONS]).toEqual([1, 2]);
  });

  it('只接受受支持版本的整数', () => {
    expect(isSupportedAssetPlannerDocumentVersion(1)).toBe(true);
    expect(isSupportedAssetPlannerDocumentVersion(2)).toBe(true);
    for (const v of [0, 3, 99, 1.5, NaN, '2', null, undefined]) expect(isSupportedAssetPlannerDocumentVersion(v)).toBe(false);
  });
});
