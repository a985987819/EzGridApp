import { useState } from 'react'
import { centsToYuan, parseTradeAmount } from '../domain/money'
import { splitPrice } from '../domain/splitAmount'

/** 输入框保留原始文本，留空默认值仅参与换算，避免覆盖 placeholder。 */
export function useTradeAmount(initialPriceText: string, initialShares: string, defaultShares = '', defaultPrice = '') {
  const [unit, setUnit] = useState(initialPriceText)
  const [shares, setShares] = useState(initialShares)
  const [total, setTotal] = useState<string | null>(null)
  const count = shares.trim() || defaultShares
  let priceText = unit
  let totalText = total ?? ''
  let amountError = ''
  try {
    if (total !== null) priceText = splitPrice(total, count)
    else {
      const amount = parseTradeAmount(unit.trim() || defaultPrice, count, '买入')
      totalText = centsToYuan(amount.priceCents * amount.qty)
    }
  } catch (e) {
    if (total !== null) amountError = (e as Error).message
  }
  function changePrice(value: string) {
    setTotal(null)
    setUnit(value)
  }
  function changeShares(value: string) {
    if (total !== null && !amountError) changePrice(priceText)
    setShares(value)
  }
  function changeTotal(value: string) {
    setUnit('')
    setTotal(value)
  }
  return { priceText, shares, totalText, amountError, changePrice, changeShares, changeTotal }
}
