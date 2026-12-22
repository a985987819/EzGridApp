// ============================================================
// 资产组合 Store — 底仓 + 定投 + 快照 + 数据同步
// ============================================================

import { create } from 'zustand';
import type { Asset, Portfolio, PortfolioType, Snapshot, SnapshotData, SyncStatus } from '@/types';
import { generateId, roundToCents } from '@/lib/calculations';
import { normalizeSettings, reconcileWatchlistLinks } from '../lib/validateDocument';
import { storageKey } from '@/lib/syncIdentity';
import { readHistory, readPortfolios, writeAssets } from '../lib/assetStorage';
import { useSettingsStore } from './settingsStore';

const STORAGE_KEY_PORTFOLIOS = 'asset-planner-portfolios';
const STORAGE_KEY_SNAPSHOTS = 'asset-planner-snapshots';

// 默认空方案（初始化 / 重载 / 全清共用）
function createDefaultPortfolio(type: PortfolioType): Portfolio {
  return {
    id: generateId(),
    userId: null,
    name: type === 'base' ? '默认底仓' : '默认定投',
    type,
    assets: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

// 资产侧名称/品类/代码变化 → 同步到关联自选条目
// 用更新后的 watchlistId（支持改关联/新关联）；值未变或未关联则跳过
function syncAssetToWatchlist(
  prev: Asset | undefined,
  updates: Partial<Pick<Asset, 'category' | 'name' | 'amount' | 'code' | 'watchlistId'>>
) {
  if (updates.name === undefined && updates.category === undefined && updates.code === undefined) return;
  const newWatchlistId = 'watchlistId' in updates ? updates.watchlistId : prev?.watchlistId;
  if (!newWatchlistId) return;
  useSettingsStore.getState().propagateAssetChange(newWatchlistId, {
    name: updates.name,
    category: updates.category,
    code: updates.code,
  });
}

// ---- Store ----
interface PortfolioStore {
  // 数据
  basePortfolios: Portfolio[];
  dcaPortfolios: Portfolio[];
  snapshots: Snapshot[];
  syncStatus: SyncStatus;

  // 当前活跃方案（默认取第一个）
  activeBaseId: string | null;
  activeDCAId: string | null;

  // 计算属性 (getter-like)
  getActiveBase: () => Portfolio | null;
  getActiveDCA: () => Portfolio | null;

  // 底仓操作
  addBaseAsset: (category: string, name: string, amount: number, opts?: { watchlistId?: string; code?: string }) => void;
  updateBaseAsset: (assetId: string, updates: Partial<Pick<Asset, 'category' | 'name' | 'amount' | 'code' | 'watchlistId'>>) => void;
  removeBaseAsset: (assetId: string) => void;

  // 定投操作
  addDCAAsset: (category: string, name: string, amount: number, opts?: { watchlistId?: string; code?: string }) => void;
  updateDCAAsset: (assetId: string, updates: Partial<Pick<Asset, 'category' | 'name' | 'amount' | 'code' | 'watchlistId'>>) => void;
  removeDCAAsset: (assetId: string) => void;

  // 自选条目变更 → 同步到所有关联资产（由 settingsStore 调用）
  propagateWatchlistChange: (
    watchlistId: string,
    updates: { name?: string; category?: string; code?: string }
  ) => void;
  // 自选条目被删除 → 解除关联资产的链接
  unlinkWatchlist: (watchlistId: string) => void;

  // 方案操作
  createPortfolio: (name: string, type: PortfolioType) => string;
  setActivePortfolio: (id: string, type: PortfolioType) => void;
  deleteActivePortfolio: (type: PortfolioType) => void;

  // 快照
  createSnapshot: (label: string, replaceId?: string) => void;
  createDailySnapshot: () => void;
  removeSnapshot: (id: string) => void;
  restoreSnapshot: (id: string) => void;

  // 同步状态
  setSyncStatus: (status: SyncStatus) => void;

  // 本地落盘（供外部应用数据后调用）
  persistLocal: () => void;

  // 按当前身份命名空间重载（身份切换 / 迁移后用）
  reloadFromStorage: () => void;

  clearAll: () => void;
}

export const usePortfolioStore = create<PortfolioStore>((set, get) => {
  // 初始化（读取当前身份命名空间的数据）
  const portfolios = readPortfolios();
  const basePortfolios = portfolios.filter((p) => p.type === 'base');
  const dcaPortfolios = portfolios.filter((p) => p.type === 'dca');

  // 确保至少有一个默认方案
  if (basePortfolios.length === 0) basePortfolios.push(createDefaultPortfolio('base'));
  if (dcaPortfolios.length === 0) dcaPortfolios.push(createDefaultPortfolio('dca'));

  const snapshots = readHistory();

  // persist helper（写入当前身份命名空间）
  const persist = () => {
    const { basePortfolios, dcaPortfolios } = get();
    writeAssets({ portfolios: [...basePortfolios, ...dcaPortfolios] });
  };

  // update portfolio helper
  const updatePortfolio = (
    type: PortfolioType,
    updater: (p: Portfolio) => Portfolio
  ) => {
    set((state) => {
      const key = type === 'base' ? 'basePortfolios' : 'dcaPortfolios';
      const list = state[key];
      const activeId = type === 'base' ? state.activeBaseId : state.activeDCAId;
      const idx = list.findIndex((p) => p.id === activeId);
      if (idx === -1) return state;

      const updated = [...list];
      updated[idx] = {
        ...updater(list[idx]),
        updatedAt: new Date().toISOString(),
      };

      return { [key]: updated } as any;
    });
    persist();
  };

  // add asset helper
  const addAsset = (
    type: PortfolioType,
    category: string,
    name: string,
    amount: number,
    opts?: { watchlistId?: string; code?: string }
  ) => {
    updatePortfolio(type, (p) => ({
      ...p,
      assets: [
        ...p.assets,
        {
          id: generateId(),
          category,
          name: name.trim() || category,
          amount: roundToCents(amount),
          sortOrder: p.assets.reduce((m, a) => Math.max(m, a.sortOrder ?? 0), 0) + 1,
          code: opts?.code,
          watchlistId: opts?.watchlistId,
        },
      ],
    }));
  };

  return {
    basePortfolios,
    dcaPortfolios,
    snapshots,
    syncStatus: 'idle',
    activeBaseId: basePortfolios[0]?.id ?? null,
    activeDCAId: dcaPortfolios[0]?.id ?? null,

    getActiveBase: () => {
      const { basePortfolios: bp, activeBaseId } = get();
      return bp.find((p) => p.id === activeBaseId) ?? null;
    },

    getActiveDCA: () => {
      const { dcaPortfolios: dp, activeDCAId } = get();
      return dp.find((p) => p.id === activeDCAId) ?? null;
    },

    // ---- 底仓资产 CRUD ----
    addBaseAsset: (category, name, amount, opts) =>
      addAsset('base', category, name, amount, opts),

    updateBaseAsset: (assetId, updates) => {
      const prev = get().getActiveBase()?.assets.find((a) => a.id === assetId);
      const normalized =
        updates.amount !== undefined ? { ...updates, amount: roundToCents(updates.amount) } : updates;
      updatePortfolio('base', (p) => ({
        ...p,
        assets: p.assets.map((a) =>
          a.id === assetId ? { ...a, ...normalized } : a
        ),
      }));
      syncAssetToWatchlist(prev, updates);
    },

    removeBaseAsset: (assetId) => {
      updatePortfolio('base', (p) => ({
        ...p,
        assets: p.assets.filter((a) => a.id !== assetId),
      }));
    },

    // ---- 定投资产 CRUD ----
    addDCAAsset: (category, name, amount, opts) =>
      addAsset('dca', category, name, amount, opts),

    updateDCAAsset: (assetId, updates) => {
      const prev = get().getActiveDCA()?.assets.find((a) => a.id === assetId);
      const normalized =
        updates.amount !== undefined ? { ...updates, amount: roundToCents(updates.amount) } : updates;
      updatePortfolio('dca', (p) => ({
        ...p,
        assets: p.assets.map((a) =>
          a.id === assetId ? { ...a, ...normalized } : a
        ),
      }));
      syncAssetToWatchlist(prev, updates);
    },

    removeDCAAsset: (assetId) => {
      updatePortfolio('dca', (p) => ({
        ...p,
        assets: p.assets.filter((a) => a.id !== assetId),
      }));
    },

    // ---- 自选-资产联动 ----
    propagateWatchlistChange: (watchlistId, updates) => {
      const mapAssets = (list: Portfolio[]) =>
        list.map((p) => ({
          ...p,
          assets: p.assets.map((a) => {
            if (a.watchlistId !== watchlistId) return a;
            const next = { ...a };
            if (updates.name !== undefined && updates.name !== a.name) next.name = updates.name;
            if (updates.category !== undefined && updates.category !== a.category) next.category = updates.category;
            if (updates.code !== undefined && (updates.code ?? '') !== (a.code ?? '')) next.code = updates.code;
            return next;
          }),
        }));

      set((state) => ({
        basePortfolios: mapAssets(state.basePortfolios),
        dcaPortfolios: mapAssets(state.dcaPortfolios),
      }));
      persist();
    },

    unlinkWatchlist: (watchlistId) => {
      const mapAssets = (list: Portfolio[]) =>
        list.map((p) => ({
          ...p,
          assets: p.assets.map((a) =>
            a.watchlistId === watchlistId ? { ...a, watchlistId: undefined } : a
          ),
        }));

      set((state) => ({
        basePortfolios: mapAssets(state.basePortfolios),
        dcaPortfolios: mapAssets(state.dcaPortfolios),
      }));
      persist();
    },

    // ---- 方案操作 ----
    createPortfolio: (name, type) => {
      const newPortfolio: Portfolio = {
        id: generateId(),
        userId: null,
        name,
        type,
        assets: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      set((state) => {
        const key = type === 'base' ? 'basePortfolios' : 'dcaPortfolios';
        return {
          [key]: [...state[key], newPortfolio],
          [type === 'base' ? 'activeBaseId' : 'activeDCAId']: newPortfolio.id,
        } as any;
      });
      persist();
      return newPortfolio.id;
    },

    setActivePortfolio: (id, type) => {
      set(
        type === 'base' ? { activeBaseId: id } : { activeDCAId: id }
      );
    },

    deleteActivePortfolio: (type) => {
      set((state) => {
        const key = type === 'base' ? 'basePortfolios' : 'dcaPortfolios';
        const activeKey =
          type === 'base' ? 'activeBaseId' : 'activeDCAId';
        const list = state[key];
        const activeId = state[activeKey];

        // 至少保留一个
        if (list.length <= 1) return state;

        const filtered = list.filter((p) => p.id !== activeId);

        return {
          [key]: filtered,
          [activeKey]: filtered[0]?.id ?? null,
        } as any;
      });
      persist();
    },

    // ---- 快照 ----
    createSnapshot: (label, replaceId) => {
      const basePortfolio = get().getActiveBase();
      const dcaPortfolio = get().getActiveDCA();
      const settings = useSettingsStore.getState();

      if (!basePortfolio || !dcaPortfolio) throw new Error('缺少底仓或定投方案，未保存历史记录');

      const snapshotData: SnapshotData = {
        basePortfolio,
        dcaPortfolio,
        settings: {
          monthlySalary: settings.monthlySalary,
          dcaRatioLimit: settings.dcaRatioLimit,
          currency: settings.currency,
          categories: settings.categories,
          watchlist: settings.watchlist,
        },
      };

      if (replaceId) {
        const existing = get().snapshots.find(s => s.id === replaceId);
        if (existing && JSON.stringify(existing.snapshotData) === JSON.stringify(snapshotData)) return;
      }

      const snapshot: Snapshot = {
        id: generateId(),
        userId: null,
        label,
        snapshotData,
        createdAt: new Date().toISOString(),
      };

      const snapshots = [snapshot, ...get().snapshots.filter(s => s.id !== replaceId)];
      writeAssets({ snapshots });
      set({ snapshots });
    },

    createDailySnapshot: () => {
      const today = new Date().toLocaleDateString('zh-CN');
      const label = `资产记录 ${today}`;
      const existing = get().snapshots.find((snapshot) => snapshot.label === label);

      get().createSnapshot(label, existing?.id);
    },

    removeSnapshot: (id) => {
      const snapshots = get().snapshots.filter(sn => sn.id !== id);
      writeAssets({ snapshots });
      set({ snapshots });
    },

    restoreSnapshot: (id) => {
      const snapshot = get().snapshots.find((s) => s.id === id);
      if (!snapshot) return;

      const { basePortfolio, dcaPortfolio } = snapshot.snapshotData;
      const settings = normalizeSettings(snapshot.snapshotData.settings, useSettingsStore.getState());
      const state = get();
      const updatedAt = new Date().toISOString();
      const restore = (list: Portfolio[], activeId: string | null, saved: Portfolio) =>
        reconcileWatchlistLinks(list.map(p => p.id === activeId ? { ...saved, id: p.id, updatedAt } : p), settings);
      const base = restore(state.basePortfolios, state.activeBaseId, basePortfolio);
      const dca = restore(state.dcaPortfolios, state.activeDCAId, dcaPortfolio);
      writeAssets({ portfolios: [...base, ...dca], settings });
      set({ basePortfolios: base, dcaPortfolios: dca });
      useSettingsStore.setState(settings);
    },

    setSyncStatus: (status) => set({ syncStatus: status }),

    persistLocal: persist,

    // 按当前身份命名空间重载数据（身份切换 / 迁移后调用）
    reloadFromStorage: () => {
      const portfolios = readPortfolios();
      let basePortfolios = portfolios.filter((p) => p.type === 'base');
      let dcaPortfolios = portfolios.filter((p) => p.type === 'dca');
      if (basePortfolios.length === 0) basePortfolios = [createDefaultPortfolio('base')];
      if (dcaPortfolios.length === 0) dcaPortfolios = [createDefaultPortfolio('dca')];
      const snapshots = readHistory();

      set({
        basePortfolios,
        dcaPortfolios,
        snapshots,
        activeBaseId: basePortfolios[0].id,
        activeDCAId: dcaPortfolios[0].id,
      });
    },

    clearAll: () => {
      const defaultBase = createDefaultPortfolio('base');
      const defaultDCA = createDefaultPortfolio('dca');

      set({
        basePortfolios: [defaultBase],
        dcaPortfolios: [defaultDCA],
        snapshots: [],
        activeBaseId: defaultBase.id,
        activeDCAId: defaultDCA.id,
      });

      localStorage.removeItem(storageKey(STORAGE_KEY_PORTFOLIOS));
      localStorage.removeItem(storageKey(STORAGE_KEY_SNAPSHOTS));
    },
  };
});
