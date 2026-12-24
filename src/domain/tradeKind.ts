/**
 * 明细/挂单行的「分支类型 + 完成状态 + 第几次卖出」纯派生工具（V9.85）。
 *
 * 目的：让一眼能分清 常规买单待卖 / 先卖后买 / 回本链 / 底仓做T / 碎步T / 单纯做T，
 * 以及是否已完成；并给出「当前价格将要第 N 次卖出」的次数。
 * 纯函数、无 IO、无 React，配色与文案由页面消费。
 */
import type { SellExecution } from './types'

export type TradeKind = 'normal' | 'sellFirst' | 'chain' | 'baseT' | 'stepT' | 'simpleT'

/** 类型的固定展示名（与颜色一一对应，色值在 styles.css 的 [data-kind] 里）。 */
export const TRADE_KIND_LABEL: Record<TradeKind, string> = {
  normal: '常规',
  sellFirst: '先卖后买',
  chain: '回本链',
  baseT: '底仓做T',
  stepT: '碎步T',
  simpleT: '单纯做T',
}

export interface KindFlags {
  isBaseT: boolean
  isStepT?: boolean
  isSimpleT: boolean
  isChain: boolean
  sellFirst: boolean
  holding: boolean
}

/**
 * 互斥优先级（越靠前越先判定，保证一行只属于一种）：
 * 碎步T > 底仓做T > 单纯做T > 回本链 > 先卖后买 > 常规。
 * `holding` 只用于调用方决定完成状态，这里不影响类型。
 */
export function resolveTradeKind(f: KindFlags): TradeKind {
  if (f.isStepT) return 'stepT'
  if (f.isBaseT) return 'baseT'
  if (f.isSimpleT) return 'simpleT'
  if (f.isChain) return 'chain'
  if (f.sellFirst) return 'sellFirst'
  return 'normal'
}

/**
 * 每个批次「真实卖出」发生过几次（键 = lotId）。
 * 排除挂钩合成卖出（`hedgedFromSellRow` 有值），它只是暂记、不算一次真实卖出。
 */
export function sellCountsByLot(sells: readonly SellExecution[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const s of sells) {
    if (!s.lotId) continue
    if (s.hedgedFromSellRow !== undefined) continue
    m.set(s.lotId, (m.get(s.lotId) ?? 0) + 1)
  }
  return m
}

export interface SellOrdinal {
  /** 这笔是同一批次内的第几次卖出（1 起） */
  n: number
  /** 同一批次一共卖出过几次 */
  total: number
}

/**
 * 每条真实卖出在同批次内的「第几次卖出」（键 = sourceRow）。
 * 排序：卖出日期升序（空日期排最前），同日按行号，保证稳定。
 */
export function sellOrdinalsByRow(sells: readonly SellExecution[]): Map<number, SellOrdinal> {
  const byLot = new Map<string, SellExecution[]>()
  for (const s of sells) {
    if (!s.lotId || s.hedgedFromSellRow !== undefined) continue
    const arr = byLot.get(s.lotId) ?? []
    arr.push(s)
    byLot.set(s.lotId, arr)
  }
  const out = new Map<number, SellOrdinal>()
  for (const arr of byLot.values()) {
    arr.sort((a, b) => {
      const da = a.soldAt ?? ''
      const db = b.soldAt ?? ''
      if (da === db) return a.sourceRow - b.sourceRow
      return da < db ? -1 : 1
    })
    arr.forEach((s, i) => out.set(s.sourceRow, { n: i + 1, total: arr.length }))
  }
  return out
}
