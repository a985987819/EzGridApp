/**
 * 统一「状态语言」的展示组件（V9.88，落实 docs/功能流程优化设计方案.md §3 / §8）。
 *
 * 把「类型色 / 状态语气 / 第 N 次卖出」三种徽标收敛到一处，明细、挂单、概览、流水共用，
 * 避免各页各写一套 class 与文案。样式仍来自 `styles.css` 的 `.kind-chip/.status-chip/.ordinal-chip`，
 * 这里只负责按 `TradeKind` 取标签与语气，不做任何派生计算（逻辑零改动）。
 */
import { TRADE_KIND_LABEL, type TradeKind } from '../domain/tradeKind'

/** 类型徽标：左侧色条同源的「这是哪种分支」。`label` 可覆盖文案（如图例用短名）。 */
export function KindChip({ kind, label }: { kind: TradeKind; label?: string }) {
  return (
    <span className="kind-chip" data-kind={kind}>
      {label ?? TRADE_KIND_LABEL[kind]}
    </span>
  )
}

/**
 * 状态徽标（第二列，语气色）：完成=绿，未完成/进行中=橙。
 * 状态文案由调用方按现有派生给出（不改口径），本组件只决定语气色。
 */
export function StatusChip({ text, done, kind }: { text: string; done?: boolean; kind?: TradeKind }) {
  return (
    <span className="status-chip" data-done={done ? '1' : '0'} data-kind={kind}>
      {text}
    </span>
  )
}

/** 「当前价格将要第 N 次卖出」次数徽标。 */
export function OrdinalChip({ text }: { text: string }) {
  return (
    <span className="ordinal-chip" data-testid="sell-ordinal">
      {text}
    </span>
  )
}
