// ============================================================
// 一次性数据迁移 — 旧全局 localStorage → 当前身份命名空间
// 无 PIN 状态保持干净默认；个人数据只在输入对应 PIN 后出现
// ============================================================

import { fetchCloudDocument } from '@/lib/supabase';
import { isPristine, mergeDuplicateCategories, type CloudDocument } from '@/lib/dataDocument';
import { getSyncUserId, storageKey } from '@/lib/syncIdentity';
import { checkPortfolios, checkSnapshots, normalizeSettings } from './validateDocument';
import { writeAssets } from './assetStorage';
import { usePortfolioStore } from '@/stores/portfolioStore';
import { useSettingsStore } from '@/stores/settingsStore';

const BASE_PORTFOLIOS = 'asset-planner-portfolios';
const BASE_SNAPSHOTS = 'asset-planner-snapshots';
const BASE_SETTINGS = 'asset-planner-settings';
const KEYS = [BASE_PORTFOLIOS, BASE_SNAPSHOTS, BASE_SETTINGS];
const MIGRATION_MARKER = 'asset-planner-migration-v1';

export async function migrateLegacyData(): Promise<void> {
  const uid = getSyncUserId();
  const occupied = () => localStorage.getItem(MIGRATION_MARKER) !== null ||
    KEYS.some(key => localStorage.getItem(storageKey(key)) !== null);
  if (!uid || occupied()) return;
  const raw = KEYS.map(key => localStorage.getItem(key));
  if (raw.every(v => v === null)) return;

  const portfolios: unknown = JSON.parse(raw[0] ?? '[]');
  const snapshots: unknown = JSON.parse(raw[1] ?? '[]');
  checkPortfolios(portfolios);
  checkSnapshots(snapshots);
  const settings = normalizeSettings(JSON.parse(raw[2] ?? '{}'));
  const doc: CloudDocument = { version: 1, exportedAt: '', portfolios, snapshots, settings };
  if (isPristine(doc)) return;

  // 异步查询期间可能已经切换身份，或在别的页面写入了新数据。
  const remote = await fetchCloudDocument();
  if (getSyncUserId() !== uid || occupied() ||
    KEYS.some((key, i) => localStorage.getItem(key) !== raw[i])) return;

  // 原文、目标和标记都写入成功后，才可以移除旧键。
  KEYS.forEach((key, i) => {
    const value = raw[i];
    if (value === null) return;
    const backup = key + ':backup';
    const previous = localStorage.getItem(backup);
    if (previous !== null && previous !== value) throw new Error('存在不同的旧版资产备份，已停止迁移');
    localStorage.setItem(backup, value);
  });
  const useLocal = !remote || isPristine(remote.data);
  if (useLocal) writeAssets({ portfolios, snapshots, settings });
  localStorage.setItem(MIGRATION_MARKER, '1');
  for (const key of KEYS) localStorage.removeItem(key);

  if (useLocal) {
    useSettingsStore.getState().reloadFromStorage();
    usePortfolioStore.getState().reloadFromStorage();
    mergeDuplicateCategories();
  }
}
