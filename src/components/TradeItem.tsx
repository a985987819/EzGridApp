/**
 * 明细行卡片（V9.25 从 TradesPage 抽出）：明细列表与价格树 hover 浮层共用。
 *
 * 一行 = 一个 RawRecord（买入批次）+ 派生的 lot / sell。配色口径（V9.11）：
 * 红 = 待卖（目标价 / 剩余量），蓝 = 待回补买（买入 / 回补价 + 量），已完成不标色。
 */
import { Card, Tag } from '../ui/kit'
import { useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { serialToIso } from '../domain/defaults'
import { price, qty, signedMoney, tone } from '../ui/format'
import type { TradeKind } from '../domain/tradeKind'
import type { TradeRow } from '../domain/tradeState'
import type { BuySplit } from '../domain/types'
import type { TradeProfitBasis } from '../domain/tradeDisplayProfit'


/** 行上的买入日期（可空） */
export function buyDateOf(r: TradeRow): string | null {
  return r.lot?.buyDate ?? serialToIso(r.rec.buyDateSerial)
}

/** 行上的卖出日期（可空） */
export function sellDateOf(r: TradeRow): string | null {
  return r.sell?.soldAt ?? ((r.rec.soldQty ?? 0) > 0 ? serialToIso(r.rec.sellDateSerial) : null)
}

/** 与日期区间筛选一致，优先显示卖出日，其次为买入日。 */
export function tradeDate(r: TradeRow): string | null {
  return sellDateOf(r) ?? buyDateOf(r)
}

export function tradeLabel(r: TradeRow): string {
  const sold = r.sell !== null || (r.rec.soldQty ?? 0) > 0
  const p = sold ? r.sell?.priceCents ?? r.rec.targetPriceCents : r.rec.buyPriceCents
  const q = sold ? r.sell?.qty ?? r.rec.soldQty : r.lot?.qty ?? r.rec.buyQtyRaw
  return `${tradeDate(r) ?? '日期未填'} · ${sold ? '卖' : '买'} ${price(p)} × ${qty(q)} 股`
}

export function TradeItem({
  row,
  onClick,
  extraTag,
  anim,
  chain,
  profitCents,
  profitBasis,
  profitTitle,
  edited,
  kind,
  done,
  ordinalText,
  restoredTargetPrices,
  buyTargets,
  onSwipeDelete,
  onSwipeEdit,
}: {
  row: TradeRow
  onClick?: () => void
  /** 追加到标签行的页内标签（明细页的挂钩状态等；hover 预览不传） */
  extraTag?: ReactNode
  /**
   * V9.37 进场/退场动效：new = 新增落位（弹窗收成一行）、leaving = 删除滑出、
   * done = 刚完成洗一层青。样式全在 styles.css 的 `[data-anim=…]` 里。
   */
  anim?: 'new' | 'leaving' | 'done'
  /**
   * V9.46 回本链身份：anchor = 亏着清仓的那笔（链的锚点），member = 归进别人链里的一笔；
   * V9.49：branch = 价位槽里那笔「同价再卖 / 同价买回」，点开能看到整条链的账。
   */
  chain?: 'anchor' | 'member' | 'branch'
  /** V9.70：底仓做T 的已实现价差；传 null/数字时覆盖右上角盈利显示（undefined = 用原 sell 盈利） */
  profitCents?: number | null
  /** 右上角盈利采用哪一类展示口径；同时写入 data 属性，方便核对与回归。 */
  profitBasis?: TradeProfitBasis
  /** 盈利口径的简短说明，用于悬停与辅助技术。 */
  profitTitle?: string
  /** V9.71：是否真的和新建时不同（由 domain/edit 的 editedFromCreation 派生，不再只看 editedAt） */
  edited?: boolean
  /**
   * V9.85：分支类型（常规 / 先卖后买 / 回本链 / 底仓做T / 单纯做T）。
   * 决定左侧色条颜色 + 行首类型徽标；不传则回退旧的待卖红 / 待买蓝。
   */
  kind?: TradeKind
  /** 这一行是否已完成（完成后整行变淡 + 状态徽标） */
  done: boolean
  /** 「当前价格将要第 N 次卖出」次数徽标（V9.97 并入目标行，不再单独成徽标） */
  ordinalText?: string
  restoredTargetPrices?: readonly number[]
  buyTargets?: readonly BuySplit[]
  /**
   * 左滑露出的删除动作（明细页传；价格树 hover 浮层不传，保持只读）。
   * 不需要先打开详情抽屉就能删；原生拖拽/触摸都支持，竖向滚动不受影响。
   */
  onSwipeDelete?: () => void
  /**
   * V9.79：左滑露出「编辑」——底仓做T全部回补的行没有删除入口（已锁定），
   * 但子单填错了还得能改，所以改成露出编辑、打开详情去改子单。
   * V9.106：所有条目左滑都露出「编辑」，与 onSwipeDelete 并排（可同时存在）。
   */
  onSwipeEdit?: () => void
}) {
  const { rec, lot, sell } = row
  const buyDate = buyDateOf(row)
  const sellDate = sellDateOf(row)
  const date = tradeDate(row)
  const deleted = Boolean(rec.deletedAt)
  const holding = (lot?.remainingQty ?? 0) > 0
  const awaitingBuy = !done && !holding && sell?.rebuyStatus === 'pending'
  const buyP = rec.soldLotId ? null : rec.buyPriceCents
  const buyQ = lot ? lot.qty : rec.buyQtyRaw ?? 0
  // V9.26.1 状态区分：文字一律默认色；待卖（红）/待买（蓝）用左边框 + 右下角挂单角标表达
  const stateCls = holding ? ' pending-sell' : awaitingBuy ? ' pending-buy' : ''
  const targetP = lot?.targetPriceCents ?? rec.targetPriceCents
  const targetLabel = restoredTargetPrices?.length === 1 ? price(restoredTargetPrices[0]) :
    restoredTargetPrices?.length ? `${restoredTargetPrices.length} 档` : price(targetP)

  // —— 左滑动作（删除 / 编辑）：给出 onSwipeDelete 或 onSwipeEdit 时启用，二者并排 ——
  const swipeActionCount = (onSwipeEdit ? 1 : 0) + (onSwipeDelete ? 1 : 0)
  const swipeEnabled = swipeActionCount > 0
  const REVEAL = swipeActionCount * 72 + Math.max(0, swipeActionCount - 1) * 6
  const [dx, setDx] = useState(0)
  const drag = useRef<{ x: number; y: number; axis: 'x' | 'y' | '?'; baseDx: number } | null>(null)
  /** V9.73：滑动后浏览器可能补一个 click，别让它把刚露出的按钮又收回去 */
  const movedRef = useRef(false)
  const suppressClick = useRef(false)
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!swipeEnabled || (e.pointerType === 'mouse' && e.button !== 0)) return
    drag.current = { x: e.clientX, y: e.clientY, axis: '?', baseDx: dx }
    movedRef.current = false
  }
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d) return
    const mx = e.clientX - d.x
    const my = e.clientY - d.y
    if (d.axis === '?') {
      if (Math.abs(mx) < 8 && Math.abs(my) < 8) return
      d.axis = Math.abs(mx) > Math.abs(my) ? 'x' : 'y'
    }
    if (d.axis !== 'x') return
    if (Math.abs(mx) >= 8) movedRef.current = true
    // V9.74：从当前露出量继续拖——按钮露出后向右滑是连续收回，而不是第一下就弹回去
    const raw = d.baseDx + mx
    // 统一左滑露出动作（V9.106：删除/编辑并排，已删除行的「恢复」也走左滑）
    const next = Math.max(-REVEAL, Math.min(0, raw))
    setDx(next)
  }
  const onPointerUp = () => {
    if (!drag.current) return
    drag.current = null
    if (movedRef.current) {
      suppressClick.current = true
      window.setTimeout(() => { suppressClick.current = false }, 400)
    }
    setDx((cur) => (Math.abs(cur) >= REVEAL / 2 ? -REVEAL : 0))
  }
  const revealed = Math.abs(dx) >= REVEAL / 2
  // V9.73：左滑进度——动作按钮随之从小浮起并长到整行高
  const swipeProgress = Math.min(1, Math.abs(dx) / REVEAL)
  const actionStyle = (rgb: string): CSSProperties => ({
    transform: `scale(${0.48 + swipeProgress * 0.52})`,
    opacity: swipeProgress,
    pointerEvents: revealed ? 'auto' : 'none',
    boxShadow: `0 ${4 + 10 * swipeProgress}px ${10 + 16 * swipeProgress}px rgba(${rgb}, ${0.16 + 0.22 * swipeProgress})`,
  })

  return (
    <div
      className="trade-swipe"
      data-swipe={swipeEnabled ? 'enabled' : 'off'}
      data-swiping={dx !== 0 ? '1' : undefined}
      data-revealed={revealed ? '1' : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      {swipeEnabled && (
        <div className="trade-swipe-actions">
          {onSwipeEdit && (
            <button
              type="button"
              className="trade-swipe-action edit"
              tabIndex={revealed ? 0 : -1}
              aria-hidden={!revealed}
              aria-label="编辑"
              style={actionStyle('43, 122, 233')}
              onClick={(e) => {
                e.stopPropagation()
                setDx(0)
                onSwipeEdit()
              }}
            >
              {/* 仅滑出时渲染文字：避免全局按文本找「编辑」按钮时命中隐藏的滑出按钮 */}
              {dx !== 0 ? '编辑' : ''}
            </button>
          )}
          {onSwipeDelete && (
            <button
              type="button"
              className={`trade-swipe-action${deleted ? ' restore' : ''}`}
              tabIndex={revealed ? 0 : -1}
              aria-hidden={!revealed}
              style={actionStyle(deleted ? '25, 200, 185' : '208, 69, 63')}
              onClick={(e) => {
                e.stopPropagation()
                setDx(0)
                onSwipeDelete()
              }}
            >
              {deleted ? '恢复' : '删除'}
            </button>
          )}
        </div>
      )}
      <div
        className="trade-swipe-front"
        style={{ transform: `translateX(${dx}px)`, transition: drag.current ? 'none' : undefined }}
        onClickCapture={(e) => {
          // 捕获阶段拦截：露出动作时先收起、不误开详情；滑过也不把这次点击当「打开」。
          // 必须 capture——冒泡阶段 Card 的 onClick 已经先把抽屉打开了。
          // V9.73：刚滑完浏览器补的 click 直接吞掉，保留刚露出的删除按钮。
          if (suppressClick.current) {
            e.stopPropagation()
            return
          }
          if (dx !== 0) {
            e.stopPropagation()
            setDx(0)
          }
        }}
      >
    <Card
      hoverable={Boolean(onClick)}
      onClick={onClick}
      className={`trade-item${stateCls}${deleted ? ' deleted' : ''}`}
      data-row={rec.sourceRow}
      data-kind={kind}
      data-done={done ? '1' : undefined}
      data-anim={anim}
      data-chain={chain}
    >
      <div className="head">
        {date
          ? <time className="trade-date num" dateTime={date}>{sellDate ? '卖出' : '买入'} {date}</time>
          : <span className="trade-date muted">日期未填</span>}
        <span className="name">{rec.stockName}</span>
        <span className="trade-result">
          {done && <span className="trade-done" data-testid="trade-done" role="img" aria-label="已完成" title="已完成">✅</span>}
          <span
            className={`profit ${tone(profitCents !== undefined ? profitCents : sell?.profitCents ?? null)}`}
            data-profit-basis={profitBasis ?? 'raw'}
            title={profitTitle}
          >
            {/* V9.33：被全额挂住的裸卖盈利状态——V9.106 起不再写「暂缓」，按回补状态写「待回补 / 已回补」
                V9.70：底仓做T 用已实现价差覆盖（没有成交时显示 —） */}
            {profitCents !== undefined
              ? signedMoney(profitCents)
              : sell ? (sell.hedgedHold ? (sell.rebuyStatus === 'pending' ? '待回补' : '已回补') : signedMoney(sell.profitCents)) : '—'}
          </span>
        </span>
      </div>
      {/* 中部信息一律默认色（V9.26.1）：方向语义交给左边框与右下角挂单角标 */}
      <div className="mid">
        <span className="path num">
          {/* V9.97：只保留「这一笔本来做了什么」+「目标要做什么」；删去「实际」二字；
              数字用黑体、目标用浅色；「第几次卖出」并入目标行，不再单列徽标 */}
          <span className="path-fact path-line">
            {buyP !== null ? (
              <>
                买入 {price(buyP)}
                {buyQ > 0 && <b> × {qty(buyQ)}</b>}
              </>
            ) : rec.soldLotId ? (
              <>成本 {price(rec.buyPriceCents)}</>
            ) : (sell?.actualRebuyQty ?? 0) > 0 ? (
              <>已买回 {qty(sell!.actualRebuyQty!)} 股</>
            ) : null}
            {rec.soldQty ? (
              <>
                {buyP !== null || rec.soldLotId || (sell?.actualRebuyQty ?? 0) > 0 ? ' · ' : ''}
                卖出 {price(sell?.priceCents ?? rec.targetPriceCents)} × {qty(rec.soldQty)}
              </>
            ) : null}
          </span>
          {/* V9.107：待回补行右上「挂买」已写明回补价，「→ 计划回补」这一行删掉 */}
          {!awaitingBuy && (
            <span className="path-target path-line">
              {holding ? (
                <>→ 计划卖 {targetLabel}{ordinalText ? `（${ordinalText}）` : ''}</>
              ) : (
                <>已卖出</>
              )}
            </span>
          )}
        </span>
      </div>
      {buyDate && sellDate && (
        <div className="dates num">
          <span>{rec.soldLotId ? '来源买入' : '买入'} <b>{buyDate}</b></span>
        </div>
      )}
      <div className="tag-row">
        {/* V9.97：状态交给颜色/透明度；这里只保留必要角标（挂钩入口、缺价格、改过、已删除、挂单量） */}
        {extraTag}
        {sell && sell.priceCents === null && <Tag size="small" variant="soft" color="app-red">缺价格</Tag>}
        {edited && <Tag size="small" variant="soft" color="purple">改过</Tag>}
        {deleted && <Tag size="small" variant="soft" color="app-red">已删除</Tag>}
        {holding && (
          <span className="order-chip sell">
            挂卖 {targetLabel} × {qty(lot?.remainingQty ?? 0)}
          </span>
        )}
        {awaitingBuy && (
          <span className="order-chip buy">
            挂买 {price(buyTargets?.[0]?.priceCents ?? sell?.rebuyPriceCents ?? rec.earlyBuyPriceCents)} × {qty(buyTargets?.[0]?.qty ?? sell?.rebuyRemainingQty ?? sell?.qty ?? 0)}
            {buyTargets && buyTargets.length > 1 && ` 等 ${buyTargets.length} 档`}
          </span>
        )}
      </div>
    </Card>
      </div>
    </div>
  )
}
