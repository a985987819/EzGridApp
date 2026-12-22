// ============================================================
// 数据文档 — 导出/导入/云同步共用的统一格式
// ============================================================

import type { Portfolio, Snapshot, UserSettings } from '@/types';
import { DEFAULT_SETTINGS } from '@/types';
import { usePortfolioStore } from '@/stores/portfolioStore';
import { useSettingsStore } from '@/stores/settingsStore';
import { mergeCategories } from '@/lib/categoryMerge';
import { prepareAssetDocument } from './validateDocument';
import { writeAssets } from './assetStorage';
import { ASSET_PLANNER_DOCUMENT_VERSION } from '@/lib/dataSchema';

export interface CloudDocument {
  version: number;
  exportedAt: string;
  portfolios: Portfolio[];
  snapshots: Snapshot[];
  settings: UserSettings;
}

// 全新设备 / 全新用户的判空（云端播种/迁移守卫共用）
export function isPristine(doc: CloudDocument | null | undefined): boolean {
  if (!doc) return true;
  const s = doc.settings || ({} as CloudDocument['settings']);
  return (
    doc.portfolios.every((p) => p.assets.length === 0) &&
    doc.snapshots.length === 0 &&
    (s.watchlist || []).length === 0 &&
    (s.categories || []).every((c) => c.isBuiltin) &&
    !s.monthlySalary &&
    s.dcaRatioLimit === DEFAULT_SETTINGS.dcaRatioLimit &&
    s.currency === DEFAULT_SETTINGS.currency
  );
}

// 汇总当前全部状态为一个文档
export function buildDocument(): CloudDocument {
  const p = usePortfolioStore.getState();
  const s = useSettingsStore.getState();

  return {
    version: ASSET_PLANNER_DOCUMENT_VERSION,
    exportedAt: new Date().toISOString(),
    portfolios: [...p.basePortfolios, ...p.dcaPortfolios],
    snapshots: p.snapshots,
    settings: {
      monthlySalary: s.monthlySalary,
      dcaRatioLimit: s.dcaRatioLimit,
      currency: s.currency,
      categories: s.categories,
      watchlist: s.watchlist,
    },
  };
}

// 文档内容指纹（不含 exportedAt，仅比较语义数据）
export function documentFingerprint(doc: CloudDocument): string {
  return JSON.stringify({
    portfolios: doc.portfolios,
    snapshots: doc.snapshots,
    settings: doc.settings,
  });
}

/** 落盘成功后才发布到两个 store，避免同一份导入只恢复一半。 */
function commitDocument(doc: CloudDocument) {
  const { portfolios, snapshots, settings } = doc;
  const base = portfolios.filter(p => p.type === 'base');
  const dca = portfolios.filter(p => p.type === 'dca');
  writeAssets({ portfolios, snapshots, settings });
  usePortfolioStore.setState({
    basePortfolios: base, dcaPortfolios: dca, snapshots,
    activeBaseId: base[0].id, activeDCAId: dca[0].id,
  });
  useSettingsStore.setState(settings);
}

export function mergeDuplicateCategories() {
  const doc = buildDocument();
  const merged = mergeCategories(doc);
  if (merged !== doc) commitDocument(merged);
}

export function applyDocument(doc: CloudDocument): boolean {
  try {
    commitDocument(mergeCategories(prepareAssetDocument(doc, buildDocument())));
    return true;
  } catch {
    return false;
  }
}

export function importDocument(json: string, confirm?: (doc: CloudDocument) => boolean): boolean {
  let data: unknown;
  try { data = JSON.parse(json.replace(/^\uFEFF/, '')); }
  catch { throw new Error('无法解析 JSON，请选择完整的资产规划备份文件'); }
  const doc = mergeCategories(prepareAssetDocument(data, buildDocument()));
  if (confirm && !confirm(doc)) return false;
  commitDocument(doc);
  return true;
}
