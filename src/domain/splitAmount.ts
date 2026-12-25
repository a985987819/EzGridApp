import { centsToYuan, parseTradeAmount, toCents } from './money'

// 金额只用于反算单价，账本仍只保存整数分和股数。
export function splitPrice(total: string, shares: string) {
  const cents = toCents(total)
  const count = Number(shares)
  if (!/^\d+$/.test(shares.trim()) || !Number.isSafeInteger(count) || count <= 0) throw new Error('份数须为正整数')
  if (!/^\d+(?:\.\d{1,2})?$/.test(total.trim()) || !cents || cents <= 0) throw new Error('金额须大于 0，最多两位小数')
  if (cents % count) throw new Error('金额不能按股数分摊到整分，请调整金额或股数')
  return centsToYuan(cents / count)
}

export function splitAmount(unit: string, shares: string, side: '买入' | '卖出', limit: number) {
  const amount = parseTradeAmount(unit, shares, side, '目标')
  if (amount.qty > limit) throw new Error('本档最多可填 ' + limit + ' 股')
  return amount
}
